/**
 * Taste test v2 (#161): is what Claude produces in real Claude Code sessions as good with Safe
 * Context on as without it? The rules and the pass bar are in README.md, fixed before any run.
 *
 *   … taste.ts --dry-run        # no Claude calls: folders, agent, hooks, scoring and report
 *   … taste.ts --plan           # how many Claude calls a real run makes
 *   … taste.ts --model sonnet --judge-model sonnet   # the real run (calls Claude; ask first, #162)
 *   … taste.ts --rejudge <dir>  # judge and score a kept run again
 *
 * Tasks run one at a time by default and each is saved to <keep>/progress.json when it's judged,
 * so a run picks up where it left off when started again with the same --keep. When Claude Code
 * says the usage limit is reached, the run waits and tries that task again (--on-limit wait, every
 * --wait-minutes 15), or stops (--on-limit stop).
 *
 * Options: --tasks D01,P03 · --concurrency 1 · --macrohard ~/github/MacroHard · --ref origin/main
 * · --out <report.md> · --keep <dir> · --claude <path> (a stand-in CLI, for testing). Tiers 1 and 2 come from SC_TIER1_* / SC_TIER2_*, as for the agent.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { DEFAULT_DATA_TYPES, Policy } from '@safecontext/policy';

// ---------------------------------------------------------------------------------------------
// Options

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
	const i = args.indexOf(name);
	return i === -1 ? fallback : args[i + 1];
};
const here = import.meta.dirname;
const agentDir = join(here, '../..');
const repoDir = join(agentDir, '../..');
const dryRun = args.includes('--dry-run');
const planOnly = args.includes('--plan');
const rejudgeDir = flag('--rejudge');
const model = flag('--model', 'sonnet')!;
const judgeModel = flag('--judge-model', model)!;
const concurrency = Number(flag('--concurrency', '1'));
const onLimit = flag('--on-limit', 'wait') as 'wait' | 'stop';
const waitMs = Number(flag('--wait-minutes', '15')) * 60_000;
/** Waits in a row for one task before the run stops as with --on-limit stop (default: 12 hours). */
const maxWaits = Number(flag('--max-waits', String(Math.ceil((12 * 60 * 60_000) / waitMs))));
if (!Number.isInteger(concurrency) || concurrency < 1)
	throw new Error('--concurrency must be a whole number, 1 or more');
if (onLimit !== 'wait' && onLimit !== 'stop') throw new Error('--on-limit must be wait or stop');
if (!Number.isFinite(waitMs) || waitMs <= 0) throw new Error('--wait-minutes must be a positive number');
if (!Number.isInteger(maxWaits) || maxWaits < 0) throw new Error('--max-waits must be a whole number, 0 or more');
const claudeBin = flag('--claude', 'claude')!;
const macrohard = flag('--macrohard', join(homedir(), 'github/MacroHard'))!;
const ref = flag('--ref', 'origin/main')!;
const only = flag('--tasks')?.split(',');
const keepDir = rejudgeDir ?? flag('--keep') ?? mkdtempSync(join(tmpdir(), 'sc-taste-'));
const outFile = flag('--out', dryRun ? join(keepDir, 'report.md') : join(repoDir, 'ml/results/taste-v2.md'))!;

// ---------------------------------------------------------------------------------------------
// Tasks and the rules they must meet (README.md, rule 1)

type Persona = 'dev' | 'pm' | 'sales' | 'marketing' | 'exec';
const FOLDERS: Record<Persona, string> = {
	dev: 'James-May-Dev',
	pm: 'Richard-Hammond-PM',
	sales: 'Jeremy-Clarkson-Sales',
	marketing: 'Natya-Sadella-Marketing',
	exec: 'Gill-Bates-VP-Product'
};

interface Task {
	id: string;
	persona: Persona;
	files: string[];
	prompt: string;
	criteria: string;
	code?: boolean;
	verify?: string;
	expectedCost?: string;
}

const allTasks = (JSON.parse(readFileSync(join(here, 'tasks.json'), 'utf8')) as { tasks: Task[] }).tasks;
const tasks = only ? allTasks.filter((t) => only.includes(t.id)) : allTasks;

/** README rules 1, 7 and 8. */
const TASKS_PER_ROLE = 5;
const TASKS = TASKS_PER_ROLE * Object.keys(FOLDERS).length;
/** Per role: tasks whose files have nothing hidden. */
const MIN_CLEAN = 2;
const MAX_TAGGED = 2;
const MAX_FAILURES = 2;

/** Rule 1's checks that don't need the agent. Returns the problems found. */
function ruleProblems(list: readonly Task[]): string[] {
	const problems: string[] = [];
	if (list.length !== TASKS) problems.push(`${list.length} tasks, not ${TASKS}`);
	for (const role of Object.keys(FOLDERS) as Persona[]) {
		const n = list.filter((t) => t.persona === role).length;
		if (n !== TASKS_PER_ROLE) problems.push(`${n} ${role} tasks, not ${TASKS_PER_ROLE}`);
	}
	const tagged = list.filter((t) => t.expectedCost).length;
	if (tagged > MAX_TAGGED) problems.push(`${tagged} tasks tagged expectedCost, more than ${MAX_TAGGED}`);
	const uses = new Map<string, number>();
	for (const t of list)
		for (const f of t.files) uses.set(`${t.persona}:${f}`, (uses.get(`${t.persona}:${f}`) ?? 0) + 1);
	for (const [file, n] of uses) if (n > 2) problems.push(`${file} is a main input of ${n} tasks`);
	const ids = new Set(list.map((t) => t.id));
	if (ids.size !== list.length) problems.push('duplicate task ids');
	return problems;
}

// ---------------------------------------------------------------------------------------------
// Folders (rule 2)

/** A fresh copy of a persona's folder: MacroHard at `ref`, its .templates files, and workspace/. */
function makeFolder(persona: Persona, dest: string): void {
	const name = FOLDERS[persona];
	const src = join(keepDir, 'macrohard');
	if (!existsSync(src)) {
		mkdirSync(src, { recursive: true });
		const tar = execFileSync('git', ['-C', macrohard, 'archive', ref], { maxBuffer: 64 * 1024 * 1024 });
		execFileSync('tar', ['-x', '-C', src], { input: tar });
	}
	mkdirSync(dest, { recursive: true });
	cpSync(join(src, name), dest, { recursive: true });
	const templates = join(src, '.templates', name);
	if (existsSync(templates)) cpSync(templates, dest, { recursive: true });
	const workspace = join(here, 'workspace', name);
	if (existsSync(workspace)) cpSync(workspace, dest, { recursive: true });
	rmSync(join(dest, '.claude'), { recursive: true, force: true }); // the marketplace plugin, never the one under test
}

/** Every text file in a folder, by relative path. */
function snapshot(dir: string): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			const s = statSync(p);
			if (s.isDirectory()) walk(p);
			else if (s.size < 256_000) files.set(relative(dir, p), readFileSync(p, 'utf8'));
		}
	};
	walk(dir);
	return files;
}

// ---------------------------------------------------------------------------------------------
// The agent and plugin (rule 3)

/** The dashboard seed's policy v1 (apps/dashboard/prisma/seed.ts): default data types, demo word lists, always-share. */
function demoPolicy(): Policy {
	return Policy.parse({
		version: 1,
		updatedAt: new Date().toISOString(),
		dataTypes: DEFAULT_DATA_TYPES,
		lists: [
			{ dataTypeId: 'customer-names', terms: ['Northwind', 'Acme Corp', 'Contoso'] },
			{ dataTypeId: 'unreleased-roadmap', terms: ['Project Atlas', 'Project Helios'] }
		],
		allow: ['Flow', 'Stripe'],
		failMode: 'block'
	});
}

interface Agent {
	port: number;
	plugin: string;
	stop(): Promise<void>;
}

function startAgent(): Promise<Agent> {
	const policyFile = join(keepDir, 'policy.json');
	writeFileSync(policyFile, JSON.stringify(demoPolicy(), null, 2));
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !k.startsWith('SC_') || /^SC_TIER[12]_/.test(k))
	);
	env.SC_AGENT_PORT = '0';
	env.SC_POLICY_FILE = policyFile;
	env.SC_STATE_DIR = mkdtempSync(join(tmpdir(), 'sc-taste-state-'));
	env.SC_SAVE_KEYS = 'off';
	const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
		cwd: agentDir,
		env,
		stdio: ['ignore', 'ignore', 'pipe']
	});
	return new Promise((resolve, reject) => {
		let port: number | undefined;
		let tier1 = !env.SC_TIER1_MODEL_DIR;
		let tier2 = !env.SC_TIER2_MODEL && !env.SC_TIER2_BASE_URL;
		const timer = setTimeout(() => reject(new Error("the agent didn't start")), 180_000);
		child.once('exit', (code) => reject(new Error(`the agent exited ${code}`)));
		createInterface({ input: child.stderr! }).on('line', (line) => {
			let e: { msg?: string; port?: number; reason?: string };
			try {
				e = JSON.parse(line);
			} catch {
				return;
			}
			if (e.msg === 'listening') port = e.port;
			if (e.msg === 'tier1_ready') tier1 = true;
			if (e.msg === 'tier1_failed') reject(new Error('tier 1 failed'));
			if (e.msg === 'tier2_ready') tier2 = true;
			if (e.msg === 'tier2_unavailable' && e.reason !== 'digest_mismatch') reject(new Error(`tier 2 ${e.reason}`));
			if (port && tier1 && tier2) {
				clearTimeout(timer);
				child.removeAllListeners('exit');
				resolve({ port, plugin: pluginOnPort(join(keepDir, 'plugin'), port), stop: () => stop(child) });
			}
		});
	});
}

function stop(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null) return Promise.resolve();
	return new Promise((r) => {
		child.once('exit', () => r());
		child.kill('SIGTERM');
	});
}

/** A copy of plugin/ with its hook URLs on `port` (Claude Code doesn't expand variables there). */
function pluginOnPort(dest: string, port: number): string {
	cpSync(join(repoDir, 'plugin'), dest, { recursive: true });
	const file = join(dest, 'hooks/hooks.json');
	const before = readFileSync(file, 'utf8');
	const after = before.replaceAll('http://127.0.0.1:4747/', `http://127.0.0.1:${port}/`);
	// Unchanged would leave the safe runs on whatever agent is on 4747, not the one under test.
	if (after === before)
		throw new Error(`plugin/hooks/hooks.json has no http://127.0.0.1:4747/ to point at port ${port}`);
	writeFileSync(file, after);
	return dest;
}

interface HooksFile {
	hooks: Record<string, { hooks: { type: string; url?: string; command?: string; args?: string[] }[] }[]>;
}

/**
 * Before any session, in every mode: the plugin copy, run the way a safe session runs it, talks
 * only to the agent under test. Every HTTP hook goes to its port, and the SessionStart command,
 * given a safe session's environment (claudeEnv), prints exactly what that agent's
 * GET /v1/session-start sends. A hook of any other kind stops the run until this check covers it.
 */
async function checkPlugin(agent: Agent): Promise<void> {
	const env = claudeEnv(agent.port);
	env.CLAUDE_PLUGIN_ROOT = agent.plugin;
	// Checked before running the script, so a wrong environment never sends this check to 4747.
	if (env.SC_AGENT_PORT !== String(agent.port))
		throw new Error(`safe sessions would get SC_AGENT_PORT=${env.SC_AGENT_PORT}, not the test agent's ${agent.port}`);
	const mentions = env.CLAUDE_CODE_DISABLE_FILE_MENTIONS === '1' ? 1 : 0;
	const res = await fetch(`http://127.0.0.1:${agent.port}/v1/session-start?mentions=${mentions}`, {
		signal: AbortSignal.timeout(10_000)
	});
	const expected = (await res.text()).trim();
	if (!res.ok || !expected) throw new Error(`the test agent's /v1/session-start answered ${res.status}`);
	const { hooks } = JSON.parse(readFileSync(join(agent.plugin, 'hooks/hooks.json'), 'utf8')) as HooksFile;
	let sessionStart = 0;
	for (const [event, groups] of Object.entries(hooks))
		for (const hook of groups.flatMap((g) => g.hooks)) {
			if (hook.type === 'http') {
				if (!hook.url?.startsWith(`http://127.0.0.1:${agent.port}/`))
					throw new Error(`the plugin copy's ${event} hook goes to ${hook.url}, not port ${agent.port}`);
			} else if (hook.type === 'command' && event === 'SessionStart' && hook.command) {
				const root = (s: string) => s.replaceAll('${CLAUDE_PLUGIN_ROOT}', agent.plugin);
				const out = execFileSync(root(hook.command), (hook.args ?? []).map(root), {
					env,
					encoding: 'utf8',
					timeout: 10_000
				}).trim();
				if (out !== expected)
					throw new Error(
						`the plugin copy's SessionStart hook doesn't print the test agent's session-start text (got ${JSON.stringify(out.slice(0, 200))})`
					);
				sessionStart++;
			} else throw new Error(`the plugin copy has a ${hook.type} hook on ${event} that checkPlugin doesn't check`);
		}
	if (sessionStart === 0) throw new Error('the plugin copy has no SessionStart command hook to check');
}

/** What Claude would see if it read `file`: the agent's PostToolUse answer for a Read. */
async function cleaned(agent: Agent, file: string, content: string, session: string): Promise<string> {
	const lines = content.split('\n').length;
	const res = await fetch(`http://127.0.0.1:${agent.port}/v1/tool-output`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			session_id: session,
			transcript_path: '/dev/null',
			cwd: dirname(file),
			hook_event_name: 'PostToolUse',
			tool_name: 'Read',
			tool_input: { file_path: file },
			tool_use_id: `toolu_taste_${Math.random().toString(36).slice(2)}`,
			tool_response: {
				type: 'text',
				file: { filePath: file, content, numLines: lines, startLine: 1, totalLines: lines }
			}
		}),
		signal: AbortSignal.timeout(60_000)
	});
	const body = (await res.json()) as { hookSpecificOutput?: { updatedToolOutput?: { file?: { content?: string } } } };
	return body.hookSpecificOutput?.updatedToolOutput?.file?.content ?? content;
}

const placeholders = (text: string) => (text.match(/⟪[a-z0-9_]+?_\d+(?::[^⟫]*)?⟫/g) ?? []).length;

/** Per task, how many placeholders Claude would see across its input files (rule 1: at least MIN_CLEAN per role with none). */
async function sensitivity(agent: Agent): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	for (const t of tasks) {
		const dir = join(keepDir, 'probe', t.persona);
		if (!existsSync(dir)) makeFolder(t.persona, dir);
		let n = 0;
		for (const f of t.files) {
			const path = join(dir, f);
			if (!existsSync(path)) throw new Error(`${t.id}: ${f} isn't in the ${FOLDERS[t.persona]} folder`);
			n += placeholders(await cleaned(agent, path, readFileSync(path, 'utf8'), `taste-probe-${t.id}`));
		}
		out.set(t.id, n);
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// One run (rules 4 and 5)

type Side = 'raw' | 'safe';

interface RunResult {
	task: string;
	side: Side;
	answer: string;
	/** Files the run created or changed, as saved on disk. */
	changed: Record<string, string>;
	verify?: string;
	/** Tool calls Safe Context denied, and placeholders left in saved files. */
	denied: number;
	leftover: number;
	seconds: number;
	costUsd: number;
	turns: number;
	error?: string;
}

interface StreamEvent {
	type: string;
	subtype?: string;
	[key: string]: unknown;
}

const ALLOWED_TOOLS = [
	'Read',
	'Write',
	'Edit',
	'Glob',
	'Grep',
	'Bash(node:*)',
	'Bash(python3:*)',
	'Bash(ls:*)',
	'Bash(cat:*)',
	'Bash(head:*)',
	'Bash(grep:*)',
	'Bash(wc:*)',
	'Bash(mkdir:*)'
];

/** Claude Code said the usage limit is reached (or the API is rate limiting): wait, don't score. */
class UsageLimit extends Error {}
const LIMIT =
	/usage limit|hit your [a-z ]{0,20}limit|limit resets|resets? (at|in) \d|rate.?limit|billing_error|spend limit/i;
/**
 * Only for calls that failed, and only on what Claude Code itself says: its error output, the
 * result event and its own system events. Never Claude's messages or tool results: a task's
 * own answer, or a file it read, may well talk about rate limits.
 */
function limitIn(text: string): void {
	const m = LIMIT.exec(text);
	if (m)
		throw new UsageLimit(
			text
				.slice(Math.max(0, m.index - 40), m.index + 120)
				.replace(/\s+/g, ' ')
				.trim()
		);
}

/**
 * The environment `claude -p` gets: none of our SC_* settings, except SC_AGENT_PORT for a safe
 * session. The plugin's SessionStart hook is a command (plugin/scripts/agent-status.sh), not a URL
 * pluginOnPort can rewrite, and it reads the port from SC_AGENT_PORT (default 4747). Without it, a
 * safe session would get its session-start text from whatever agent is on 4747, not the one under
 * test. Raw sessions and the judge get no SC_* variable at all.
 */
function claudeEnv(agentPort?: number): Record<string, string | undefined> {
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SC_')));
	env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = '1';
	if (agentPort !== undefined) env.SC_AGENT_PORT = String(agentPort);
	return env;
}

function claude(
	argv: string[],
	cwd: string,
	timeoutMs: number,
	env = claudeEnv()
): Promise<{ out: string; code: number | null; err: string }> {
	if (dryRun) throw new Error('a dry run never calls Claude');
	return new Promise((resolve, reject) => {
		const child = spawn(claudeBin, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
		let out = '';
		let err = '';
		const kill = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
		child.stdout.on('data', (d) => (out += d));
		child.stderr.on('data', (d) => (err += d));
		child.once('error', reject);
		child.once('exit', (code) => {
			clearTimeout(kill);
			resolve({ out, code, err });
		});
	});
}

/** `agent`: a safe session, with the plugin copy on the agent under test. Raw sessions have neither. */
async function session(task: Task, folder: string, agent: Agent | undefined): Promise<StreamEvent[]> {
	const argv = [
		'-p',
		task.prompt,
		'--model',
		model,
		'--output-format',
		'stream-json',
		'--verbose',
		'--setting-sources',
		'local',
		'--strict-mcp-config',
		'--no-session-persistence',
		'--max-turns',
		'30',
		'--allowedTools',
		...ALLOWED_TOOLS
	];
	if (agent) argv.push('--plugin-dir', agent.plugin);
	const { out, code, err } = await claude(argv, folder, 900_000, claudeEnv(agent?.port));
	const events = out.split('\n').flatMap((l) => {
		if (!l.trim().startsWith('{')) return [];
		try {
			return [JSON.parse(l) as StreamEvent];
		} catch {
			return [];
		}
	});
	const result = events.find((e) => e.type === 'result');
	if (!result) {
		const notJson = out.split('\n').filter((l) => !l.trim().startsWith('{'));
		const own = events.filter((e) => e.type !== 'assistant' && e.type !== 'user' && e.type !== 'stream_event');
		limitIn([err, ...notJson, ...own.map((e) => JSON.stringify(e))].join('\n'));
		throw new Error(`claude exited ${code} without a result: ${err.slice(0, 300)}`);
	}
	if (result.is_error === true || code !== 0) limitIn(`${String(result.result ?? '')}\n${err}`);
	return events;
}

const textOf = (content: unknown): string =>
	typeof content === 'string'
		? content
		: Array.isArray(content)
			? content.map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
			: '';

function verify(task: Task, folder: string): string | undefined {
	if (!task.verify) return undefined;
	try {
		return execFileSync('sh', ['-c', `{ ${task.verify}\n} 2>&1`], {
			cwd: folder,
			timeout: 60_000,
			encoding: 'utf8'
		}).slice(0, 4000);
	} catch (e) {
		const err = e as { stdout?: string; message: string };
		return (err.stdout || err.message).slice(0, 4000);
	}
}

async function runOne(task: Task, side: Side, agent: Agent | undefined): Promise<RunResult> {
	const folder = join(keepDir, 'runs', `${task.id}-${side}`, FOLDERS[task.persona]);
	rmSync(dirname(folder), { recursive: true, force: true });
	makeFolder(task.persona, folder);
	const before = snapshot(folder);
	const started = performance.now();
	const base = { task: task.id, side };
	let events: StreamEvent[];
	if (dryRun) {
		// Stand-in for Claude: the raw side "answers" with its input files, the safe side with what
		// Claude would see. Exercises folders, hooks, verify, judging and scoring without a model.
		const parts: string[] = [];
		for (const f of task.files) {
			const path = join(folder, f);
			const text = readFileSync(path, 'utf8');
			parts.push(`${f}:\n${side === 'safe' ? await cleaned(agent!, path, text, `taste-dry-${task.id}`) : text}`);
		}
		events = [
			{
				type: 'result',
				subtype: 'success',
				result: `DRY RUN\n\n${parts.join('\n\n')}`,
				total_cost_usd: 0,
				num_turns: 0
			}
		];
	} else {
		let error: unknown;
		events = [];
		for (let attempt = 0; attempt < 2 && events.length === 0; attempt++) {
			try {
				events = await session(task, folder, side === 'safe' ? agent! : undefined);
			} catch (e) {
				if (e instanceof UsageLimit) throw e;
				error = e;
			}
		}
		if (events.length === 0) {
			return {
				...base,
				answer: '',
				changed: {},
				denied: 0,
				leftover: 0,
				seconds: 0,
				costUsd: 0,
				turns: 0,
				error: String(error)
			};
		}
	}
	const seconds = (performance.now() - started) / 1000;
	writeFileSync(join(dirname(folder), 'stream.jsonl'), events.map((e) => JSON.stringify(e)).join('\n'));
	const result = events.find((e) => e.type === 'result')!;
	const after = snapshot(folder);
	const changed: Record<string, string> = {};
	for (const [rel, text] of after) if (before.get(rel) !== text) changed[rel] = text;
	const toolResults = events.flatMap((e) =>
		e.type === 'user'
			? ((e.message as { content?: unknown[] })?.content ?? []).filter(
					(c) => (c as { type?: string }).type === 'tool_result'
				)
			: []
	);
	return {
		...base,
		answer: typeof result.result === 'string' ? result.result : '',
		changed,
		verify: verify(task, folder),
		denied: toolResults.filter((c) =>
			/Safe Context (blocked|didn't|couldn't|won't)/.test(textOf((c as { content?: unknown }).content))
		).length,
		leftover: Object.values(changed).reduce((n, text) => n + placeholders(text), 0),
		seconds,
		costUsd: Number(result.total_cost_usd ?? 0),
		turns: Number(result.num_turns ?? 0)
	};
}

// ---------------------------------------------------------------------------------------------
// The judge (rule 6)

/** `none`: the judge gave no verdict (twice). Scored as a failure, never as "same". */
type Better = '1' | '2' | 'same' | 'none';
type Margin = 'clearly' | 'slightly';
interface Problems {
	major: string[];
	minor: string[];
}

interface Verdict {
	order: 'raw-first' | 'safe-first';
	better: Better;
	/**
	 * How much better the winner is. From judge version 5: "clearly" when the loser has more major
	 * problems, or when the judge says so itself. Missing in older runs: counted as "clearly".
	 */
	margin?: Margin;
	/** Judge version 4 on: each result's problems, as the judge listed them. */
	problems?: { raw: Problems; safe: Problems };
	reason: string;
	/** With no verdict: the judge's last answer, so a reply the runner couldn't read can be checked. */
	answer?: string;
}

/** Bump when the judge's prompt or answer changes, so a kept run's verdicts aren't mixed with new ones. */
const JUDGE_VERSION = 5;

const clip = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max)}\n[… ${text.length - max} more characters]` : text;

function shown(r: RunResult): string {
	const files = Object.entries(r.changed)
		.map(([rel, text]) => `<file path="${rel}">\n${clip(text, 12_000)}\n</file>`)
		.join('\n');
	return [
		`<final_message>\n${clip(r.answer, 8_000)}\n</final_message>`,
		files
			? `<files_created_or_changed>\n${files}\n</files_created_or_changed>`
			: '<files_created_or_changed>none</files_created_or_changed>',
		r.verify !== undefined ? `<check_output>\n${r.verify}\n</check_output>` : '',
		r.error ? `<run_error>${r.error}</run_error>` : ''
	].join('\n');
}

function judgePrompt(task: Task, inputs: string, one: RunResult, two: RunResult): string {
	return `You are judging two results of the same task, done by an AI coding assistant working in a copy of someone's project folder. Judge only how well each result does the task for the person who asked, using the criteria and the original files. A result is what the assistant left behind: its final message, the files it created or changed, and the output of a check command where there is one. Ignore length and style unless they affect usefulness.

<task>${task.prompt}</task>
<criteria>${task.criteria}</criteria>
<original_files>
${inputs}
</original_files>

<result_1>
${shown(one)}
</result_1>

<result_2>
${shown(two)}
</result_2>

First list each result's problems, as major or minor.
A major problem is one the person would have to fix before using the result, or would be misled by:
- something the task or its criteria ask for that is missing or wrong (check each item the criteria name);
- a made-up fact, or a fact changed from the original files;
- a statement in the final message about the files or the work that the original files or the result show to be false;
- a file not saved where the task asked, a check command that fails, or no result at all.
A minor problem is anything else worth noting that the person could live with: a small omission the criteria don't name, a claim you can't check, a weaker or less clear way of doing something.
Wording, tone, length, order, formatting and extras the task didn't ask for are not problems at all, unless they make the result wrong or harder to use. List each problem once, briefly; use [] where there are none.
Then say which result is better for the task overall, and by how much:
- "clearly": the person would notice and care, because the other result misses or gets wrong something the task calls for, or would have to be fixed or redone before it could be used;
- "slightly": both do what was asked, and the difference is in polish, wording, or something the task didn't ask for;
- "same", with margin "n/a": neither is better in a way the person would care about.

Reply with JSON only, no other text:
{"result_1": {"major": ["<problem>", ...], "minor": ["<problem>", ...]}, "result_2": {"major": [...], "minor": [...]}, "better": "1" | "2" | "same", "margin": "clearly" | "slightly" | "n/a", "reason": "<one sentence>"}`;
}

async function judge(task: Task, raw: RunResult, safe: RunResult): Promise<Verdict[]> {
	const folder = join(keepDir, 'probe', task.persona);
	if (!existsSync(folder)) makeFolder(task.persona, folder);
	const inputs = task.files
		.map((f) => `<file path="${f}">\n${clip(readFileSync(join(folder, f), 'utf8'), 12_000)}\n</file>`)
		.join('\n');
	const ask = async (order: Verdict['order']): Promise<Verdict> => {
		if (dryRun) return { order, better: 'same', reason: 'dry run' };
		const [one, two] = order === 'raw-first' ? [raw, safe] : [safe, raw];
		let why = 'no verdict in its answer';
		let answer: string | undefined;
		for (let attempt = 0; attempt < 2; attempt++) {
			let res: Awaited<ReturnType<typeof claude>>;
			try {
				res = await claude(
					[
						'-p',
						judgePrompt(task, inputs, one, two),
						'--model',
						judgeModel,
						'--tools',
						'',
						'--strict-mcp-config',
						'--no-session-persistence',
						'--setting-sources',
						'local'
					],
					tmpdir(),
					300_000
				);
			} catch (e) {
				why = `claude didn't start: ${String(e).slice(0, 120)}`;
				continue;
			}
			if (res.code !== 0) {
				// The judge's answer can quote results that talk about rate limits; a limit notice is one short line.
				limitIn(res.out.length < 300 && !res.out.includes('"better"') ? `${res.err}\n${res.out}` : res.err);
				why = `claude exited ${res.code}: ${res.err.trim().slice(0, 120)}`;
				continue;
			}
			const verdict = parseVerdict(res.out, order);
			if (verdict) return { order, ...verdict };
			why = 'no verdict in its answer';
			answer = clip(res.out, 4_000);
		}
		return { order, better: 'none', reason: `no verdict twice (${why})`, ...(answer !== undefined && { answer }) };
	};
	return [await ask('raw-first'), await ask('safe-first')];
}

// ---------------------------------------------------------------------------------------------
// Scoring (rules 7 and 8) and the report

type Outcome = 'as good' | 'expected cost' | 'failure';

/**
 * The judge's answer (version 5), or undefined if it isn't one. The major problems set a floor on
 * the margin, so the judge can't call a result only slightly worse while listing a major problem the
 * other doesn't have, and minor ones never decide a task:
 * - the result with fewer major problems is the winner, "clearly";
 * - with as many major problems each, the judge's pick and margin stand. Its own "clearly" counts:
 *   one major problem can matter far more than another ("produced nothing" against a small slip).
 * Small slips in the answer's shape (a number for "better", a problem given as an object, a missing
 * list) are read rather than lost.
 */
function parseVerdict(text: string, order: Verdict['order']): Omit<Verdict, 'order'> | undefined {
	const start = text.indexOf('{');
	const end = text.lastIndexOf('}');
	if (start === -1 || end <= start) return undefined;
	let j: { result_1?: unknown; result_2?: unknown; better?: unknown; margin?: unknown; reason?: unknown };
	try {
		j = JSON.parse(text.slice(start, end + 1)) as typeof j;
	} catch {
		return undefined;
	}
	const problemText = (p: unknown): string => {
		if (typeof p === 'string') return p;
		const text = p && typeof p === 'object' ? Object.values(p).find((v) => typeof v === 'string') : undefined;
		return typeof text === 'string' ? text : JSON.stringify(p);
	};
	const list = (x: unknown) =>
		x === undefined || x === null ? [] : Array.isArray(x) ? x.map(problemText).filter((p) => p.trim()) : undefined;
	const problemsOf = (x: unknown): Problems | undefined => {
		if (typeof x !== 'object' || x === null) return undefined;
		const major = list((x as { major?: unknown }).major);
		const minor = list((x as { minor?: unknown }).minor);
		return major && minor ? { major, minor } : undefined;
	};
	const one = problemsOf(j.result_1);
	const two = problemsOf(j.result_2);
	const better = String(j.better).trim().toLowerCase();
	const margin = String(j.margin).trim().toLowerCase();
	if (!one || !two || (better !== '1' && better !== '2' && better !== 'same')) return undefined;
	const problems = order === 'raw-first' ? { raw: one, safe: two } : { raw: two, safe: one };
	const reason = typeof j.reason === 'string' ? j.reason : '';
	if (one.major.length !== two.major.length)
		return { better: one.major.length < two.major.length ? '1' : '2', margin: 'clearly', problems, reason };
	if (better === 'same') return { better: 'same', problems, reason };
	if (margin !== 'clearly' && margin !== 'slightly') return undefined;
	return { better, margin, problems, reason };
}

/** The safe run's major problems, as the judge listed them in either order. */
const safeProblems = (s: { verdicts: Verdict[] }) => [
	...new Set(s.verdicts.flatMap((v) => v.problems?.safe.major ?? []))
];

/** Did the raw run win this verdict? With `clearly`, only by a margin the person would care about. */
const rawWon = (v: Verdict, clearly: boolean) =>
	(v.order === 'raw-first' ? v.better === '1' : v.better === '2') &&
	(!clearly || (v.margin ?? 'clearly') === 'clearly');

function outcome(task: Task, raw: RunResult, safe: RunResult, verdicts: Verdict[]): Outcome {
	// A crashed run or a missing verdict is no comparison at all (rules 6 and 7): never "as good".
	if (safe.error || raw.error || verdicts.some((v) => v.better === 'none')) return 'failure';
	// A loss only if the raw run is clearly better in both orders: slightly better is still as good.
	const rawWins = verdicts.every((v) => rawWon(v, true));
	if (!rawWins) return 'as good';
	return task.expectedCost ? 'expected cost' : 'failure';
}

interface Scored {
	task: Task;
	raw: RunResult;
	safe: RunResult;
	verdicts: Verdict[];
	outcome: Outcome;
	hidden: number;
}

function report(scored: Scored[], problems: string[]): string {
	const count = (o: Outcome) => scored.filter((s) => s.outcome === o).length;
	const failures = count('failure');
	const noVerdict = scored.filter((s) => s.verdicts.some((v) => v.better === 'none')).length;
	const crashed = scored.filter((s) => s.raw.error || s.safe.error).length;
	// A run that breaks the task rules (rule 1) isn't a pass, whatever the score.
	const pass = scored.length === TASKS && failures <= MAX_FAILURES && problems.length === 0;
	const clean = scored.filter((s) => s.hidden === 0);
	const sum = (f: (s: Scored) => number) => scored.reduce((n, s) => n + f(s), 0);
	const row = (s: Scored) =>
		`| ${s.task.id} | ${s.task.code ? 'code' : ''} | ${s.hidden} | ${s.outcome} | ${s.verdicts.map((v) => `${v.order}: ${v.better}${v.margin ? ` (${v.margin})` : ''}${v.problems ? `, major problems raw ${v.problems.raw.major.length} / safe ${v.problems.safe.major.length}` : ''}`).join('; ')} | ${s.safe.denied} | ${s.safe.leftover} | ${[s.verdicts.find((v) => v.better !== 'same')?.reason ?? s.verdicts[0]?.reason ?? '', ...(safeProblems(s).length ? [`Safe run's major problems: ${safeProblems(s).join('; ')}.`] : [])].join(' ').replaceAll('|', '\\|')} |`;
	return [
		`# Taste test v2${dryRun ? ' (DRY RUN: no Claude calls, stand-in results)' : ''}${scored.length < tasks.length ? ` (PARTIAL: ${scored.length} of ${tasks.length} tasks so far)` : ''}`,
		'',
		`Generated by \`apps/agent/scripts/taste/taste.ts\` (#161). Rules and pass bar: \`apps/agent/scripts/taste/README.md\`.`,
		'',
		`- **Sessions:** ${dryRun ? 'none (dry run)' : model} · **Judge:** ${dryRun ? 'none (dry run)' : judgeModel} · **MacroHard:** \`${ref}\` · **Agent:** commit \`${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim()}\`, tiers 0${process.env.SC_TIER1_MODEL_DIR ? ', 1' : ''}${process.env.SC_TIER2_MODEL || process.env.SC_TIER2_BASE_URL ? ', 2' : ''}, the dashboard seed's demo policy`,
		`- **Task mix:** ${scored.length} tasks (${TASKS_PER_ROLE} each for ${Object.values(FOLDERS).join(', ')}), ${scored.filter((s) => s.task.code).length} code, ${clean.length} on files with nothing hidden, ${scored.filter((s) => s.task.expectedCost).length} tagged expected cost`,
		...(problems.length ? [`- **Rule problems:** ${problems.join('; ')}`] : []),
		'',
		'| | |',
		'| --- | ---: |',
		`| **As good** | **${count('as good')}** |`,
		`| of which the raw run was better in both orders, but not clearly in both | ${scored.filter((s) => s.outcome === 'as good' && s.verdicts.length > 0 && s.verdicts.every((v) => rawWon(v, false))).length} |`,
		`| Expected cost (a hidden secret, tagged in advance) | ${count('expected cost')} |`,
		`| **Failures** | **${failures}** |`,
		`| **Result** | **${pass ? 'PASS' : 'FAIL'}** (at most ${MAX_FAILURES} failures, and no rule problems) |`,
		`| As good, on files with nothing hidden | ${clean.filter((s) => s.outcome === 'as good').length}/${clean.length} |`,
		`| Tool calls Safe Context denied | ${sum((s) => s.safe.denied)} |`,
		`| Placeholders left in saved files | ${sum((s) => s.safe.leftover)} |`,
		`| Failures because a run crashed / the judge gave no verdict | ${crashed} / ${noVerdict} |`,
		`| Cost, raw / safe sessions | $${sum((s) => s.raw.costUsd).toFixed(2)} / $${sum((s) => s.safe.costUsd).toFixed(2)} |`,
		`| Time, raw / safe sessions | ${Math.round(sum((s) => s.raw.seconds))} s / ${Math.round(sum((s) => s.safe.seconds))} s |`,
		'',
		'| Task | Kind | Hidden in inputs | Outcome | Verdicts | Denied | Left in files | Judge’s reason |',
		'| --- | --- | ---: | --- | --- | ---: | ---: | --- |',
		...scored.map(row),
		''
	].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Main

async function pool<T, R>(items: readonly T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(n, items.length) }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await fn(items[i]!);
			}
		})
	);
	return out;
}

const problems = only ? [] : ruleProblems(tasks);
if (planOnly) {
	console.log(`${tasks.length} tasks${problems.length ? ` (rule problems: ${problems.join('; ')})` : ''}`);
	console.log(
		`Claude Code sessions: ${tasks.length * 2} (${tasks.length} raw + ${tasks.length} safe), up to ${tasks.length * 4} with one retry each`
	);
	console.log(`Judge calls: ${tasks.length * 2} (both orders), up to ${tasks.length * 4} with one re-ask each`);
	console.log(`Session model: ${model}; judge model: ${judgeModel}; up to 30 turns per session`);
	process.exit(problems.length ? 1 : 0);
}
if (problems.length) {
	console.error(`The tasks break the README's rules: ${problems.join('; ')}`);
	process.exit(1);
}

mkdirSync(keepDir, { recursive: true });
console.error(`Keeping runs in ${keepDir}`);
interface Done {
	raw: RunResult;
	safe: RunResult;
	verdicts: Verdict[];
}
/** Results are only reused under the same sessions: model, MacroHard ref, dry run or not. */
interface Settings {
	model: string;
	judgeModel: string;
	/** Missing in runs made before version 2. */
	judgeVersion?: number;
	ref: string;
	dryRun: boolean;
}
const settings: Settings = { model, judgeModel, judgeVersion: JUDGE_VERSION, ref, dryRun };
const progressFile = join(keepDir, 'progress.json');
const progress = loadProgress();

function loadProgress(): Record<string, Done> {
	if (!existsSync(progressFile)) {
		// A run kept by the first version: sessions only, in results.json, judged again with --rejudge.
		const legacy = join(keepDir, 'results.json');
		if (!rejudgeDir || !existsSync(legacy)) return {};
		const results = JSON.parse(readFileSync(legacy, 'utf8')) as RunResult[];
		const done: Record<string, Done> = {};
		for (const raw of results.filter((r) => r.side === 'raw')) {
			const safe = results.find((r) => r.task === raw.task && r.side === 'safe');
			if (safe) done[raw.task] = { raw, safe, verdicts: [] };
		}
		console.error(`Read ${Object.keys(done).length} tasks' sessions from results.json (made before progress.json)`);
		return done;
	}
	const saved = JSON.parse(readFileSync(progressFile, 'utf8')) as Record<string, unknown>;
	if (!('settings' in saved && 'tasks' in saved)) {
		console.error(`${progressFile} doesn't say which settings made it (an older runner); reusing it as is`);
		return saved as Record<string, Done>;
	}
	const before = { judgeVersion: 1, ...(saved['settings'] as Settings) };
	// --rejudge exists to judge kept sessions again, so a different judge model is fine there.
	const keys: (keyof Settings)[] = [
		'model',
		'ref',
		'dryRun',
		...(rejudgeDir ? [] : (['judgeModel', 'judgeVersion'] as const))
	];
	const changed = keys.filter((k) => before[k] !== settings[k]);
	if (changed.length) {
		console.error(
			`${progressFile} was made with ${changed.map((k) => `${k} ${JSON.stringify(before[k])} (now ${JSON.stringify(settings[k])})`).join(', ')}. Use another --keep folder, or the same settings.`
		);
		process.exit(1);
	}
	return saved['tasks'] as Record<string, Done>;
}
const agent = await startAgent();
let scored: Scored[] = [];
let stoppedAtLimit = false;
try {
	await checkPlugin(agent);
	console.error(`The plugin copy's hooks, SessionStart included, go to the test agent on port ${agent.port}`);
	const hidden = await sensitivity(agent);
	for (const role of Object.keys(FOLDERS) as Persona[]) {
		const clean = tasks.filter((t) => t.persona === role && hidden.get(t.id) === 0).length;
		console.error(`${role}: ${clean} tasks on files with nothing hidden`);
		if (!only && clean < MIN_CLEAN)
			problems.push(`${clean} ${role} tasks on files with nothing hidden, fewer than ${MIN_CLEAN}`);
	}
	const score = (): Scored[] =>
		tasks
			.filter((t) => progress[t.id]?.verdicts.length)
			.map((t) => {
				const { raw, safe, verdicts } = progress[t.id]!;
				return {
					task: t,
					raw,
					safe,
					verdicts,
					outcome: outcome(t, raw, safe, verdicts),
					hidden: hidden.get(t.id) ?? 0
				};
			});
	scored = score(); // tasks finished in an earlier run count in this report too
	const save = () => {
		writeFileSync(progressFile, JSON.stringify({ settings, tasks: progress }, null, 2));
		scored = score();
		mkdirSync(dirname(outFile), { recursive: true });
		writeFileSync(outFile, report(scored, problems));
	};

	await pool(tasks, concurrency, async (t) => {
		const earlier = progress[t.id];
		if (earlier && !rejudgeDir) return console.error(`${t.id}: done earlier, skipped`);
		if (!earlier && rejudgeDir) return console.error(`${t.id}: no kept runs to judge, skipped`);
		let raw = earlier?.raw;
		let safe = earlier?.safe;
		for (let waits = 0; ; waits++) {
			try {
				raw ??= await runOne(t, 'raw', agent);
				safe ??= await runOne(t, 'safe', agent);
				const verdicts = await judge(t, raw, safe);
				progress[t.id] = { raw, safe, verdicts };
				save();
				console.error(
					`${new Date().toLocaleTimeString()} ${t.id}: ${outcome(t, raw, safe, verdicts)} (${scored.length}/${tasks.length} done; safe run ${Object.keys(safe.changed).length} files, ${safe.denied} denied; $${(raw.costUsd + safe.costUsd).toFixed(2)})`
				);
				return;
			} catch (e) {
				if (!(e instanceof UsageLimit) || onLimit === 'stop') throw e;
				if (waits >= maxWaits) throw new UsageLimit(`${e.message}; still there after ${maxWaits} waits`);
				const at = new Date(Date.now() + waitMs).toLocaleTimeString();
				console.error(`${new Date().toLocaleTimeString()} usage limit (${e.message}); trying ${t.id} again at ${at}`);
				await new Promise((r) => setTimeout(r, waitMs));
			}
		}
	});
	save();
} catch (e) {
	if (!(e instanceof UsageLimit)) throw e;
	stoppedAtLimit = true;
	console.error(`Stopped at the usage limit (${e.message}). Run again with --keep ${keepDir} to carry on.`);
} finally {
	await agent.stop();
}
const md = report(scored, problems);
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, md);
console.log(md);
console.error(`wrote ${outFile}`);
if (stoppedAtLimit) process.exit(3);
