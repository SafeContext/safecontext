/**
 * Table rows in text (CSV, TSV, pipe and semicolon tables), so hiding a value never changes a
 * row's columns (#106, #157). Used by tier 1 (spans stay in one cell) and by the rewriter
 * (placeholders never hold a cell separator, whatever tier found them).
 */

const SEPARATORS: ReadonlyArray<readonly [string, number]> = [
	[',', 3],
	['\t', 2],
	['|', 2],
	[';', 2]
];

/**
 * Each line's cell separator, or undefined when it isn't a table row: a line with at least 2
 * tabs, pipes or semicolons, or 3 commas, and a neighbouring line with the same number of them,
 * as a header and its rows have. Prose with a few commas doesn't line up like that.
 */
export function rowSeparators(lines: readonly string[]): Array<string | undefined> {
	const counts = lines.map((line) => SEPARATORS.map(([sep]) => line.split(sep).length - 1));
	return lines.map((_, i) => {
		const k = SEPARATORS.findIndex(([, min], k) => {
			const n = counts[i]![k]!;
			return n >= min && (counts[i - 1]?.[k] === n || counts[i + 1]?.[k] === n);
		});
		return k < 0 ? undefined : SEPARATORS[k]![0];
	});
}

/** Which lines are table rows. */
export const recordLines = (lines: readonly string[]): boolean[] =>
	rowSeparators(lines).map((sep) => sep !== undefined);

/** `text` cut into lines: each line's start offset and its text (without the line break). */
export function splitLines(text: string): Array<{ start: number; text: string }> {
	const starts = [0];
	for (const m of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) starts.push(m.index + m[0].length);
	return starts.map((start, i) => {
		const next = starts[i + 1];
		const end = next === undefined ? text.length : next - (text.slice(0, next).endsWith('\r\n') ? 2 : 1);
		return { start, text: text.slice(start, end) };
	});
}

/** The table rows of `text`: each row's [start, end) offsets and its cell separator. */
export function tableRows(text: string): Array<{ start: number; end: number; sep: string }> {
	const lines = splitLines(text);
	const seps = rowSeparators(lines.map((l) => l.text));
	return lines.flatMap((line, i) => {
		const sep = seps[i];
		return sep === undefined ? [] : [{ start: line.start, end: line.start + line.text.length, sep }];
	});
}

/**
 * A hint that can sit in a table cell: the row's separator taken out ("over 1,000,000" in a CSV
 * row → "over 1000000"), so the placeholder stays one cell.
 */
export function cellSafeHint(hint: string, sep: string): string {
	const out = sep === ',' ? hint.replace(/(\d),(?=\d{3}\b)/g, '$1') : hint;
	return out.split(sep).join(' ').replace(/ {2,}/g, ' ').trim();
}
