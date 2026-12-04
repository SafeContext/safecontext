/**
 * The model-independent parts of the GLiNER tagger (tier 1): splitting text into words, cutting
 * long texts into windows the model can take, and turning the model's scores into spans.
 * Ported from the issue #5 spike (`scripts/gliner/gliner.ts`), which matched Python `gliner`
 * 0.2.29 span for span.
 */
import { rowSeparators } from '../../table-rows.ts';

/** Which lines are table rows: see `table-rows.ts`. */
export { recordLines } from '../../table-rows.ts';

export interface Word {
	text: string;
	/** UTF-16 offsets into the original text. */
	start: number;
	end: number;
	/** A line break comes between this word and the one before it. */
	newLine?: boolean;
	/** The word's line is a table row (CSV, TSV, pipe table): see `recordLines`. */
	record?: boolean;
	/** In a table row: the word is the row's cell separator (`,`, `|`, `;`). */
	separator?: boolean;
	/** In a tab-separated row: a tab comes between this word and the one before it. */
	newCell?: boolean;
}

/** Same split as Python gliner's WhitespaceTokenSplitter: `\w+(?:[-_]\w+)*|\S`. */
export function splitWords(text: string): Word[] {
	const pattern = /[\p{L}\p{M}\p{N}_]+(?:[-_][\p{L}\p{M}\p{N}_]+)*|\S/gu;
	const lineStarts = [0];
	for (const m of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) lineStarts.push(m.index + m[0].length);
	const lines = lineStarts.map((start, i) => text.slice(start, (lineStarts[i + 1] ?? text.length + 1) - 1));
	const seps = rowSeparators(lines);
	let line = 0;
	let previousEnd = 0;
	return [...text.matchAll(pattern)].map((m) => {
		const word: Word = { text: m[0], start: m.index, end: m.index + m[0].length };
		let moved = false;
		while (line + 1 < lineStarts.length && lineStarts[line + 1]! <= m.index) {
			line++;
			moved = true;
		}
		if (moved && /[\n\r\u2028\u2029]/.test(text.slice(previousEnd, m.index))) word.newLine = true;
		const sep = seps[line];
		if (sep !== undefined) {
			word.record = true;
			if (word.text === sep) word.separator = true;
			if (sep === '\t' && !word.newLine && text.slice(previousEnd, m.index).includes('\t')) word.newCell = true;
		}
		previousEnd = word.end;
		return word;
	});
}

export interface WindowLimits {
	/** Most words per window (gliner_config `max_len`). */
	maxWords: number;
	/** Most text tokens per window, after the label prompt and special tokens. */
	maxTokens: number;
	/** Words shared by neighbouring windows, so an entity on the edge is still seen whole. */
	overlap: number;
}

/**
 * Cut `tokenCounts.length` words into `[start, end)` windows within the limits. A single word
 * longer than `maxTokens` gets a window of its own (the caller truncates its tokens).
 */
export function windows(
	tokenCounts: readonly number[],
	{ maxWords, maxTokens, overlap }: WindowLimits
): Array<[number, number]> {
	const n = tokenCounts.length;
	const out: Array<[number, number]> = [];
	let start = 0;
	while (start < n) {
		let end = start;
		let tokens = 0;
		while (end < n && end - start < maxWords && (end === start || tokens + tokenCounts[end]! <= maxTokens)) {
			tokens += tokenCounts[end]!;
			end++;
		}
		out.push([start, end]);
		if (end >= n) break;
		start = Math.max(start + 1, end - overlap);
	}
	return out;
}

export interface Scored {
	start: number;
	end: number;
	/** Index into the labels passed to the model. */
	label: number;
	score: number;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Turn the model's logits for one window, laid out `[word][width][label]`, into spans
 * (flat NER, like Python gliner): every (start word, width, label) scoring at least
 * `threshold`, highest first, dropping any that overlaps one already kept. Unlike Python
 * gliner, no span crosses a line break (#106) or a table cell (#157): spans within a line (or
 * cell) win first. A span over several lines is only used where nothing else was found, cut into
 * one piece per line; one over several cells keeps only its first cell.
 */
export function decode(
	logits: ArrayLike<number>,
	words: readonly Word[],
	labelCount: number,
	maxWidth: number,
	threshold: number
): Scored[] {
	type Found = Scored & { first: number; last: number };
	const n = words.length;
	const inLine: Found[] = [];
	const crossing: Found[] = [];
	const acrossCells: Found[] = [];
	for (let s = 0; s < n; s++) {
		let crosses = false;
		let cells = false;
		for (let w = 0; w < maxWidth && s + w < n; w++) {
			const word = words[s + w]!;
			if (w > 0 && word.newLine) crosses = true;
			if (word.separator || (w > 0 && word.newCell)) cells = true;
			const base = (s * maxWidth + w) * labelCount;
			for (let k = 0; k < labelCount; k++) {
				const score = sigmoid(logits[base + k]!);
				if (score >= threshold) {
					const span = { start: words[s]!.start, end: words[s + w]!.end, label: k, score, first: s, last: s + w };
					(crosses ? crossing : cells ? acrossCells : inLine).push(span);
				}
			}
		}
	}
	const kept: Found[] = [];
	const free = (c: { first: number; last: number }) => !kept.some((k) => c.first <= k.last && k.first <= c.last);
	// Spans within one line first, so each row, list item or heading gets its own (#106).
	for (const c of inLine.sort((a, b) => b.score - a.score)) if (free(c)) kept.push(c);
	// Then an entity written over two lines (a postal address) where nothing else was found:
	// kept as one piece per line, so the line breaks survive. Never across table rows, where
	// each line is its own record.
	for (const c of crossing.sort((a, b) => b.score - a.score)) {
		if (!free(c) || words.slice(c.first, c.last + 1).some((w) => w.record)) continue;
		let from = c.first;
		for (let i = c.first + 1; i <= c.last + 1; i++) {
			if (i > c.last || words[i]!.newLine) {
				kept.push({ ...c, start: words[from]!.start, end: words[i - 1]!.end, first: from, last: i - 1 });
				from = i;
			}
		}
	}
	// Then a span across cells of a table row ("Northwind,Logistics"), where nothing else was
	// found: only its first cell is kept. Each cell was also scored on its own above, so a later
	// cell that holds an entity was already found; what spills over ("Logistics") isn't one.
	for (const c of acrossCells.sort((a, b) => b.score - a.score)) {
		if (!free(c)) continue;
		let first = c.first;
		while (first <= c.last && words[first]!.separator) first++;
		let last = first;
		while (last < c.last && !words[last + 1]!.separator && !words[last + 1]!.newCell) last++;
		if (first <= c.last) kept.push({ ...c, start: words[first]!.start, end: words[last]!.end, first, last });
	}
	return kept
		.sort((a, b) => a.start - b.start || a.end - b.end || a.label - b.label)
		.map(({ start, end, label, score }) => ({ start, end, label, score }));
}
