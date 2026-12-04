import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isGenericValue, knownValueFinder } from './known.ts';
import { createPlaceholderStore, type SessionKey } from './placeholders.ts';
import { inSlug, isSafeWriteTarget, preferredSpellings, restoreForDisplay, restoreToolInput } from './restore.ts';
import { LOCAL_SWAP_BACK_TOOLS } from '@safecontext/policy';

const LOCAL = [...LOCAL_SWAP_BACK_TOOLS];

const project = realpathSync(mkdtempSync(join(tmpdir(), 'sc-restore-')));
mkdirSync(join(project, 'deals'));

function keyWith(values: Record<string, string>): SessionKey {
	const key = createPlaceholderStore().session('s');
	for (const [value, dataTypeId] of Object.entries(values)) key.idFor(dataTypeId, value);
	return key;
}
const key = () =>
	keyWith({
		Northwind: 'customer-names',
		'jane@northwind.example': 'customer-personal-data',
		'$4.2M': 'revenue-figures'
	});

describe('restoreToolInput', () => {
	it('puts real values back into a file path and file content', () => {
		const r = restoreToolInput(
			'Write',
			{ file_path: 'deals/⟪customer_name_1⟫-renewal.md', content: 'Dear ⟪customer_personal_data_1: ****mple⟫' },
			key(),
			project,
			LOCAL
		);
		expect(r).toEqual({
			kind: 'restored',
			count: 2,
			ids: ['customer_name_1', 'customer_personal_data_1'],
			confirm: false,
			input: { file_path: 'deals/Northwind-renewal.md', content: 'Dear jane@northwind.example' }
		});
	});

	it('swaps nested fields and keeps every other value as it was', () => {
		const r = restoreToolInput(
			'MultiEdit',
			{
				file_path: `${project}/a.md`,
				edits: [{ old_string: 'paid ⟪revenue_figure_1⟫', new_string: 'x', replace_all: false }]
			},
			key(),
			project,
			LOCAL
		);
		expect(r).toMatchObject({
			kind: 'restored',
			input: { edits: [{ old_string: 'paid $4.2M', new_string: 'x', replace_all: false }] }
		});
	});

	it('escapes values put into a Grep pattern, so they match as plain text', () => {
		const r = restoreToolInput('Grep', { pattern: 'paid ⟪revenue_figure_1⟫', path: '.' }, key(), project, LOCAL);
		expect(r).toMatchObject({ kind: 'restored', input: { pattern: 'paid \\$4\\.2M', path: '.' } });
	});

	it('reads anywhere: reading sends nothing off the Mac', () => {
		const r = restoreToolInput('Read', { file_path: '/elsewhere/⟪customer_name_1⟫.md' }, key(), project, LOCAL);
		expect(r).toMatchObject({ kind: 'restored', input: { file_path: '/elsewhere/Northwind.md' } });
	});

	it.each(['Bash', 'WebFetch', 'WebSearch', 'Agent', 'mcp__slack__send', 'SomeNewTool'])(
		'by default, never puts real values into %s',
		(tool) => {
			expect(restoreToolInput(tool, { command: 'echo ⟪customer_name_1⟫' }, key(), project, LOCAL)).toEqual({
				kind: 'none'
			});
		}
	);

	it('does nothing without a placeholder', () => {
		expect(restoreToolInput('Read', { file_path: 'a.md' }, key(), project, LOCAL)).toEqual({ kind: 'none' });
	});

	it("refuses a placeholder the key doesn't hold, naming it", () => {
		const r = restoreToolInput('Read', { file_path: '⟪customer_name_1⟫/⟪customer_name_9⟫.md' }, key(), project, LOCAL);
		expect(r).toEqual({ kind: 'refused', reason: 'unknown_placeholder', ids: ['customer_name_9'] });
	});

	it.each([
		['outside the project', '/tmp/notes.md'],
		['above the project', '../notes.md'],
		['in .git', '.git/hooks/pre-commit'],
		['in .claude', '.claude/notes.md'],
		['in a hidden folder deeper down', 'deals/.cache/a.md'],
		['into a hidden file', '.bashrc'],
		['into a protected file', 'lefthook.yml']
	])('refuses to write real values %s', (_why, path) => {
		const r = restoreToolInput('Write', { file_path: path, content: '⟪customer_name_1⟫' }, key(), project, LOCAL);
		expect(r).toEqual({ kind: 'refused', reason: 'outside_project', ids: [] });
	});

	it('writes real values into .env files', () => {
		for (const name of ['.env', '.env.local', 'deals/.env.production']) {
			expect(
				restoreToolInput(
					'Edit',
					{ file_path: name, old_string: 'X=1', new_string: 'X=⟪customer_name_1⟫' },
					key(),
					project,
					LOCAL
				).kind
			).toBe('restored');
		}
	});
});

describe('tools the policy adds', () => {
	const tools = [...LOCAL, 'mcp__slack__*', 'Bash'];

	it('puts real values into an added MCP tool, and asks the user to confirm', () => {
		const r = restoreToolInput(
			'mcp__slack__send_message',
			{ channel: 'sales', text: 'Renewal: ⟪customer_name_1⟫' },
			key(),
			project,
			tools
		);
		expect(r).toEqual({
			kind: 'restored',
			count: 1,
			ids: ['customer_name_1'],
			confirm: true,
			input: { channel: 'sales', text: 'Renewal: Northwind' }
		});
	});

	it('local file tools keep the normal permission flow', () => {
		const r = restoreToolInput('Read', { file_path: '⟪customer_name_1⟫.md' }, key(), project, tools);
		expect(r).toMatchObject({ kind: 'restored', confirm: false });
	});

	it('puts real values into Bash when added, but never into a command outside the sandbox', () => {
		expect(
			restoreToolInput('Bash', { command: 'grep ⟪customer_name_1⟫ crm.csv' }, key(), project, tools)
		).toMatchObject({
			kind: 'restored',
			confirm: true,
			input: { command: 'grep Northwind crm.csv' }
		});
		expect(
			restoreToolInput(
				'Bash',
				{ command: 'grep ⟪customer_name_1⟫ x', dangerouslyDisableSandbox: true },
				key(),
				project,
				tools
			)
		).toEqual({ kind: 'refused', reason: 'sandbox_escape', ids: [] });
	});

	it('leaves a tool the policy no longer lists alone, even a local one', () => {
		expect(restoreToolInput('Read', { file_path: '⟪customer_name_1⟫.md' }, key(), project, ['Write'])).toEqual({
			kind: 'none'
		});
	});

	it('never puts real values into a tool whose input reaches an Anthropic model, whatever the list says', () => {
		for (const tool of ['Agent', 'Task', 'WebFetch', 'WebSearch']) {
			expect(restoreToolInput(tool, { prompt: '⟪customer_name_1⟫' }, key(), project, [tool])).toEqual({ kind: 'none' });
		}
	});
});

describe('spellings', () => {
	// One customer, two spellings: "Northwind" in a document, "northwind" in a file name.
	const spelled = () => {
		const key = createPlaceholderStore().session('s');
		key.idFor('customer-names', 'Northwind');
		key.idFor('customer-names', 'northwind');
		return key;
	};
	writeFileSync(join(project, 'deals', 'northwind-renewal.md'), 'Renewal for northwind: 3 years\n');

	it('opens the file by the spelling it has on disk, even on a disk that ignores case', () => {
		const r = restoreToolInput('Read', { file_path: 'deals/⟪customer_name_1⟫-renewal.md' }, spelled(), project, LOCAL);
		expect(r).toMatchObject({ kind: 'restored', input: { file_path: 'deals/northwind-renewal.md' } });
	});

	it("matches an Edit's old_string to the spelling in the file, and writes new text with the first", () => {
		const r = restoreToolInput(
			'Edit',
			{
				file_path: 'deals/northwind-renewal.md',
				old_string: 'for ⟪customer_name_1⟫:',
				new_string: 'for ⟪customer_name_1⟫ Ltd:'
			},
			spelled(),
			project,
			LOCAL
		);
		expect(r).toMatchObject({
			kind: 'restored',
			input: { old_string: 'for northwind:', new_string: 'for Northwind Ltd:' }
		});
	});

	it('uses the lowercase spelling for a new file whose name matches nothing (#108)', () => {
		const r = restoreToolInput(
			'Write',
			{ file_path: 'deals/⟪customer_name_1⟫-notes.md', content: 'x' },
			spelled(),
			project,
			LOCAL
		);
		expect(r).toMatchObject({ kind: 'restored', input: { file_path: 'deals/northwind-notes.md' } });
	});
});

describe('isSafeWriteTarget', () => {
	it('follows symlinks out of the project', () => {
		const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sc-outside-')));
		symlinkSync(outside, join(project, 'link'));
		expect(isSafeWriteTarget('link/new.md', project)).toBe(false);
		expect(isSafeWriteTarget('deals/new.md', project)).toBe(true);
	});

	it('needs an absolute project folder and a file inside it', () => {
		expect(isSafeWriteTarget('a.md', 'relative')).toBe(false);
		expect(isSafeWriteTarget('.', project)).toBe(false);
	});
});

describe('spellings (#108)', () => {
	it('puts the capitalised spelling into running text, even if the lowercase one came first', () => {
		const key = createPlaceholderStore().session('s');
		key.idFor('customer-names', 'northwind'); // from inbox/northwind-email.md
		key.idFor('customer-names', 'Northwind'); // from the pipeline CSV
		const r = restoreToolInput(
			'Write',
			{ file_path: `${project}/review.html`, content: '<h2>⟪customer_name_1⟫: renewal</h2>' },
			key,
			project,
			LOCAL
		);
		expect(r).toMatchObject({ kind: 'restored', input: { content: '<h2>Northwind: renewal</h2>' } });
	});

	it('keeps the lowercase spelling in a file name or slug', () => {
		const key = createPlaceholderStore().session('s');
		key.idFor('customer-names', 'Northwind');
		key.idFor('customer-names', 'northwind');
		const r = restoreToolInput(
			'Write',
			{ file_path: `${project}/⟪customer_name_1⟫-email.md`, content: 'See notes/⟪customer_name_1⟫-call.md' },
			key,
			project,
			LOCAL
		);
		expect(r).toMatchObject({
			kind: 'restored',
			input: { file_path: `${project}/northwind-email.md`, content: 'See notes/northwind-call.md' }
		});
	});

	it('uses the word list’s spelling in running text when only another spelling was seen', () => {
		const key = createPlaceholderStore().session('s');
		key.idFor('customer-names', 'NORTHWIND');
		const listed = (v: string) => (v.toLowerCase() === 'northwind' ? 'Northwind' : undefined);
		const r = restoreToolInput(
			'Write',
			{ file_path: `${project}/a.md`, content: 'Hi ⟪customer_name_1⟫' },
			key,
			project,
			LOCAL,
			listed
		);
		expect(r).toMatchObject({ kind: 'restored', input: { content: 'Hi Northwind' } });
	});

	it('orders spellings for running text and for slugs', () => {
		expect(preferredSpellings(['northwind', 'NORTHWIND', 'Northwind'], false)).toEqual([
			'NORTHWIND',
			'Northwind',
			'northwind'
		]);
		expect(preferredSpellings(['Northwind', 'northwind'], true)).toEqual(['northwind', 'Northwind']);
		expect(preferredSpellings(['northwind'], false, () => 'Northwind')).toEqual(['Northwind', 'northwind']);
		expect(preferredSpellings(['northwind'], true, () => 'Northwind')).toEqual(['northwind']);
	});

	it('spots placeholders inside file names and paths, not in prose (#108)', () => {
		const at = (t: string) => {
			const i = t.indexOf('⟪');
			return inSlug(t, i, t.indexOf('⟫') + 1);
		};
		expect(at('inbox/⟪x_1⟫-email.md')).toBe(true);
		expect(at('⟪x_1⟫.md')).toBe(true);
		expect(at('see /deals/⟪x_1⟫ for more')).toBe(true);
		expect(at('open "notes/⟪x_1⟫-call.md".')).toBe(true);
		expect(at('Call ⟪x_1⟫ today.')).toBe(false);
		expect(at('<h2>⟪x_1⟫: renewal')).toBe(false);
		expect(at('⟪x_1⟫-based pricing')).toBe(false);
		expect(at('the ⟪x_1⟫/⟪y_1⟫ merger')).toBe(false);
		expect(at('the ⟪x_1⟫-Contoso deal')).toBe(false);
		expect(at('That was the end.⟪x_1⟫ said yes')).toBe(false);
	});

	it('keeps the capitalised spelling in prose next to a hyphen or slash', () => {
		const key = createPlaceholderStore().session('s');
		key.idFor('customer-names', 'northwind');
		key.idFor('customer-names', 'Northwind');
		const r = restoreToolInput(
			'Write',
			{ file_path: `${project}/a.md`, content: '⟪customer_name_1⟫-based pricing for ⟪customer_name_1⟫/partners' },
			key,
			project,
			LOCAL
		);
		expect(r).toMatchObject({ kind: 'restored', input: { content: 'Northwind-based pricing for Northwind/partners' } });
	});
});

describe('knownValueFinder', () => {
	it('finds every value the key holds, whole words, any case', () => {
		const find = knownValueFinder(key());
		const text = 'NORTHWIND paid $4.2M; Northwinds no; mail jane@northwind.example';
		expect(find(text).map((s) => [text.slice(s.start, s.end), s.dataTypeId])).toEqual([
			['NORTHWIND', 'customer-names'],
			['$4.2M', 'revenue-figures'],
			['jane@northwind.example', 'customer-personal-data']
		]);
	});

	it('leaves very short values to the tiers', () => {
		expect(knownValueFinder(keyWith({ '42': 'internal-metrics' }))('42 and 42')).toEqual([]);
	});

	it('leaves generic values (percentages, years, short numbers) to the tiers (#107)', () => {
		const find = knownValueFinder(keyWith({ '12%': 'deal-sizes', '2027': 'unreleased-roadmap', '1400': 'deal-sizes' }));
		expect(find('Up to 12% off in 2027 for 1400 seats')).toEqual([]);
		for (const v of ['12%', '3.1%', '18 %', '2027', '1400']) expect(isGenericValue(v)).toBe(true);
		for (const v of ['$4.2M', '1,400 seats', '£520', '120000', 'Northwind']) expect(isGenericValue(v)).toBe(false);
	});
});

describe('restoreForDisplay (#146)', () => {
	it('shows the real value for each placeholder the key holds, hints included', () => {
		const r = restoreForDisplay(
			'Renewing soon: ⟪customer_name_1⟫ (⟪revenue_figure_1: over $4M⟫), and ⟪customer_name_1⟫.\n',
			key()
		);
		expect(r).toEqual({
			text: 'Renewing soon: Northwind ($4.2M), and Northwind.\n',
			ids: ['customer_name_1', 'revenue_figure_1']
		});
	});

	it('leaves placeholders it doesn’t hold, and text without any, as they are', () => {
		expect(restoreForDisplay('Also ⟪customer_name_7⟫ and ⟪customer_name_1⟫', key())).toEqual({
			text: 'Also ⟪customer_name_7⟫ and Northwind',
			ids: ['customer_name_1']
		});
		expect(restoreForDisplay('Nothing hidden here.', key())).toEqual({ text: 'Nothing hidden here.', ids: [] });
		expect(restoreForDisplay('A stray ⟪ bracket', key()).ids).toEqual([]);
	});

	it('uses the word list’s spelling in running text and the lowercase one in a file name', () => {
		const k = keyWith({ northwind: 'customer-names' });
		k.idFor('customer-names', 'NORTHWIND');
		const canonical = (v: string) => (v.toLowerCase() === 'northwind' ? 'Northwind' : undefined);
		expect(restoreForDisplay('Saved deals/⟪customer_name_1⟫.md for ⟪customer_name_1⟫', k, canonical).text).toBe(
			'Saved deals/northwind.md for Northwind'
		);
	});
});
