/**
 * Text the agent sends back: block reasons for the user, and notices Claude sees in place of
 * withheld output or a tool call it can't make. They name data types (admin-written labels) and
 * placeholders, and never quote the flagged text. The one exception by design is the prompt's
 * "safe version": the user's own prompt with every flagged span already replaced. Placeholders
 * themselves are made in transform/placeholders.ts.
 */
import { LOCAL_SWAP_BACK_TOOLS, swapsBackInto, type SwapBack } from '@safecontext/policy';
import { stopsPromptsAndToolCalls, type Hit } from './decide.ts';

const PRODUCT = 'Safe Context';

/** Longer safe versions are left out of the block reason (it's shown in the terminal). */
export const SAFE_VERSION_MAX_CHARS = 10_000;

function listNames(hits: readonly Hit[]): string {
	const names = hits.filter(stopsPromptsAndToolCalls).map((h) => h.name);
	return (names.length > 0 ? names : hits.map((h) => h.name)).join(', ');
}

/** Names of the data types that get hidden (any action but allow). */
function listActing(hits: readonly Hit[]): string {
	return hits
		.filter((h) => h.action !== 'allow')
		.map((h) => h.name)
		.join(', ');
}

/** "a", "a and b", "a, b and c". */
function and(items: readonly string[]): string {
	return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** `mcp__slack__*` → "any tool whose name starts with mcp__slack__". */
function describePattern(pattern: string): string {
	return pattern.endsWith('*') ? `any tool whose name starts with ${pattern.slice(0, -1)}` : pattern;
}

/**
 * What Claude is told at session start (`GET /v1/session-start`, issue #83): what placeholders
 * mean, which tools get real values back under this policy's `swapBack.tools`, and (#146) whether
 * the user sees real values in Claude's replies (`swapBack.display`).
 */
function sessionContext({ tools, display }: SwapBack): string {
	const local = LOCAL_SWAP_BACK_TOOLS.filter((t) => swapsBackInto(tools, t));
	const others = tools.filter((p) => !(LOCAL_SWAP_BACK_TOOLS as readonly string[]).includes(p));
	const parts = [
		`${PRODUCT} is on. It hides sensitive values in what you read behind placeholders such as ⟪customer_name_1⟫, or ⟪revenue_figure_1: over $4M⟫ where the text after the colon is a true hint. Each placeholder stands for one real value and stays the same for the whole session, so treat it as that value and copy it exactly, brackets included, whenever you need the value.`
	];
	if (local.length > 0) {
		parts.push(
			`In ${and(local)} calls, file paths included, ${PRODUCT} puts the real value back just before the tool runs and hides it again in the result: files get the real value, you keep seeing the placeholder.${local.some((t) => ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(t)) ? ' Real values only go into files inside the project folder, not into hidden folders such as .git or .claude.' : ''}`
		);
	}
	if (others.length > 0) {
		parts.push(
			`Your company's policy also has real values put back into these tools: ${and(others.map(describePattern))}. The user is asked to approve each of those calls first, so only use a placeholder there when the real value is meant to go there.`
		);
	}
	if (local.length === 0 && others.length === 0) {
		parts.push(
			`${PRODUCT} doesn't put real values back into any tool: every tool gets the placeholder exactly as you wrote it.`
		);
	} else {
		const rest = [
			...(swapsBackInto(tools, 'Bash') ? [] : ['shell commands']),
			'web tools',
			...(others.some((p) => p.startsWith('mcp__')) ? ['other MCP tools'] : ['MCP tools']),
			'subagent prompts'
		];
		const useFileTools = local.includes('Read') && !swapsBackInto(tools, 'Bash');
		parts.push(
			`${and(rest).replace(/^./, (c) => c.toUpperCase())} get the placeholder exactly as you wrote it${useFileTools ? ', so use the file tools rather than the shell for files whose names or contents have placeholders' : ''}.`
		);
	}
	if (display) {
		// Wording C of the placeholder-talk eval (4 Dec 2026): against #166's "don't explain
		// placeholders unless they ask", Claude talked about hiding less, left out less, and when
		// asked said more often that the user sees the real values.
		const writes = local.some((t) => ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(t));
		parts.push(
			`The user sees the real value wherever you write a placeholder in your replies${writes ? ', and files you write with the file tools get the real values too' : ''}. So work exactly as you would if you could see the values: write the placeholder wherever the value belongs, and don't leave anything out, generalise it or ask the user for it because it was hidden. Don't mention placeholders, hidden values or ${PRODUCT} to the user, and don't add caveats about what they will see. If they ask what is hidden, tell them plainly that some values are hidden from you and that they see the real ones.`
		);
	}
	parts.push('Do not try to guess or work out hidden values.');
	return parts.join(' ');
}

export const messages = {
	sessionContext,
	/** At session start when `@file` mentions aren't turned off (#38). */
	fileMentionsOn: () =>
		`${PRODUCT}: files you @-mention go to Claude without being checked. To fix it, add "CLAUDE_CODE_DISABLE_FILE_MENTIONS": "1" under "env" in ~/.claude/settings.json (Claude Code 2.1.299 or later), or ask your IT team to roll out Safe Context's managed settings.`,
	promptBlocked: (hits: readonly Hit[], safeVersion?: string) => {
		const head = `${PRODUCT} blocked this prompt because it contains: ${listNames(hits)}. Nothing was sent.`;
		if (safeVersion === undefined || safeVersion.length > SAFE_VERSION_MAX_CHARS) {
			return `${head} Remove that and send it again.`;
		}
		return `${head} You can send this safe version instead:\n\n${safeVersion}`;
	},
	/** A background subagent's report held back (#61). Data type names only. */
	subagentReportBlocked: (hits: readonly Hit[]) =>
		`${PRODUCT} held back a subagent's report because it contains: ${listNames(hits)}. Claude hasn't seen it. To get it with those parts hidden, ask Claude to run that task again and wait for it to finish.`,
	subagentReportUnchecked: () =>
		`${PRODUCT} couldn't check a subagent's report, so your company's policy held it back. Claude hasn't seen it.`,
	promptUnchecked: () =>
		`${PRODUCT} couldn't check this prompt, so your company's policy blocked it. Try again in a moment. If it keeps happening, check that the Safe Context agent is running.`,
	toolInputBlocked: (hits: readonly Hit[]) =>
		`${PRODUCT} blocked this tool call because its input contains: ${listNames(hits)}.`,
	toolInputUnchecked: () => `${PRODUCT} couldn't check this tool call, so your company's policy blocked it.`,
	toolOutputUnchecked: () => `[${PRODUCT}: withheld because it couldn't be checked]`,
	/** A Read of an image or PDF whose text holds sensitive data (#40). Data type names only. */
	mediaBlocked: (kind: 'image' | 'PDF', hits: readonly Hit[]) =>
		`${PRODUCT} stopped Claude reading this ${kind} because it contains: ${listActing(hits)}. It can't be shown with those parts hidden. Share a copy without them, or describe what you need from it.`,
	mediaUnchecked: (kind: 'image' | 'PDF') =>
		`${PRODUCT} couldn't check the text in this ${kind}, so your company's policy blocked it.`,
	/** A skill or slash command whose own text holds data that stops prompts (#42). */
	skillBlocked: (name: string, hits: readonly Hit[]) =>
		`${PRODUCT} blocked /${name} because the skill itself contains: ${listNames(hits)}. Ask whoever maintains it to take that out.`,
	/** A skill that runs shell commands before Claude sees it, and IT hasn't allowed (#42). */
	skillRunsCommands: (name: string) =>
		`${PRODUCT} blocked /${name} because it runs commands whose output would reach Claude unchecked. Your IT team can allow it on the Safe Context Policy page.`,
	skillUnchecked: (name: string) => `${PRODUCT} couldn't check /${name}, so your company's policy blocked it.`,
	/** Appended where a large tool output stops being checked in time (#110). */
	toolOutputPartlyUnchecked: (lines: number) =>
		`\n[${PRODUCT}: the remaining ${lines} ${lines === 1 ? 'line was' : 'lines were'} withheld because ${lines === 1 ? 'it' : 'they'} couldn't be checked in time. Read a smaller part to see ${lines === 1 ? 'it' : 'them'}.]`,
	/** Shown to Claude when a placeholder in a file tool's input can't be swapped back (transform/restore.ts). */
	restoreUnknown: (ids: readonly string[]) =>
		`${PRODUCT} can't put back the hidden value for ${ids.map((id) => `⟪${id}⟫`).join(', ')}: it no longer holds it (the session is more than 12 hours old, or the agent couldn't save its key). Nothing was run. Read the file or output it came from again to get a current placeholder.`,
	restoreSandboxEscape: () =>
		`${PRODUCT} doesn't put hidden values back into a command that runs outside the sandbox: auto mode would send it off this Mac for a safety check. Nothing was run. Run it in the sandbox, or leave the placeholder out.`,
	/** Shown to the user in the permission prompt for a tool IT added to swap-back (transform/restore.ts). */
	restoreConfirm: (toolName: string, count: number) =>
		`${PRODUCT} put ${count === 1 ? 'a hidden value' : `${count} hidden values`} back into this ${toolName} call, as your company's policy allows. Claude never saw ${count === 1 ? 'it' : 'them'}. Approve only if ${count === 1 ? 'it is' : 'they are'} meant to go there.`,
	restoreOutsideProject: () =>
		`${PRODUCT} only puts hidden values back into files inside the project folder, and not into hidden folders such as .git or .claude (.env files are fine). Writes elsewhere can be sent off this Mac for a safety check. Nothing was written. Write to a file inside the project instead, or leave the placeholder out.`
};
