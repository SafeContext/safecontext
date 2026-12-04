/**
 * Structured logs: one JSON object per line on stderr.
 *
 * NEVER log prompt, file or tool text, nor anything taken from a hook input that could hold it
 * (paths, session ids, commands, URLs). `LogFields` is a closed list of metadata fields on
 * purpose: adding a free-text field should need a deliberate change here.
 */
import { appendFileSync, renameSync, statSync } from 'node:fs';
import type { HookEventName } from '@safecontext/policy';

export type LogLevel = 'info' | 'warn' | 'error';

export type LogMessage =
	| 'listening'
	/** Where the settings came from at start (#26): IT's MDM profile, the local file, or neither. */
	| 'settings_loaded'
	| 'check'
	/** Real values shown in Claude's answer on the person's screen (#146). `shown`: how many placeholders. */
	| 'display'
	| 'invalid_input'
	| 'invalid_output'
	| 'handler_error'
	| 'policy_loaded'
	| 'policy_fallback'
	/** Tier 1 model: loaded (`totalMs` = load time), failed to load, or not configured. */
	| 'tier1_ready'
	| 'tier1_failed'
	| 'tier1_off'
	| 'extract_ready'
	| 'extract_missing'
	/** A skill whose files the agent couldn't find, so it wasn't checked (#42). */
	| 'skill_unknown'
	/**
	 * Tier 2 (#16): the model server has the pinned model and answered a warm-up call
	 * (`totalMs`), can't be used yet (`reason`), or isn't configured. Tier 2 stays on when it is
	 * unavailable: its calls then fail and every span stays flagged.
	 */
	| 'tier2_ready'
	| 'tier2_unavailable'
	| 'tier2_off'
	/** One tier 2 call failed (`task`, `reason`); its spans stay flagged or get the fallback rewrite. */
	| 'tier2_call_failed'
	/**
	 * The company's model server failed (`reason`), so tier 2 uses this Mac's model for a while
	 * (#75); and the server answered again.
	 */
	| 'tier2_failover'
	| 'tier2_server_back'
	/**
	 * Saved placeholder keys (#85): ready (`deleted` old keys swept), off because the Keychain
	 * couldn't be used (keys then last until the agent stops), or one file couldn't be read or saved.
	 */
	| 'vault_ready'
	| 'vault_off'
	| 'vault_read_failed'
	| 'vault_write_failed'
	/** The local swap record couldn't be written. */
	| 'swap_log_failed';

/** Why tier 2 couldn't be used, or a call failed. Codes only, never text. */
export type Tier2LogReason =
	| 'timeout'
	| 'unreachable'
	| 'http_error'
	| 'bad_response'
	| 'cut_off'
	| 'bad_answer'
	| 'model_missing'
	| 'digest_mismatch'
	| 'no_budget';

/** How a check ended. `fail_*` means the policy's fail mode decided (SPEC.md §2a). */
export type Outcome = 'allow' | 'rewrite' | 'block' | 'fail_block' | 'fail_allow';

export interface LogFields {
	hook?: HookEventName;
	outcome?: Outcome;
	/** Why the fail mode applied. */
	failure?: 'error' | 'timeout' | 'invalid_input' | 'invalid_output';
	/** Claude Code tool name, e.g. "Read" or "mcp__slack__post". Metadata, not text. */
	tool?: string;
	/** Tier ids that ran, in order, e.g. "tier0". */
	tiers?: string[];
	policyVersion?: number;
	/** Where the policy came from. */
	policySource?: 'file' | 'default' | 'static';
	/** Why the policy file wasn't used. */
	policyError?: 'missing' | 'unreadable' | 'not_json' | 'invalid';
	/** Number of text fields checked. */
	fields?: number;
	/** Total characters checked (a size, not the text). */
	chars?: number;
	spans?: number;
	/** Spans tier 2 judged not sensitive in context and removed. */
	cleared?: number;
	/** Tier 2 task: context judgement or generalize. */
	task?: 'context' | 'generalize';
	/** Which tier 2 model server a startup check is about (#75): the company's, or this Mac's. */
	endpoint?: 'server' | 'local';
	reason?: Tier2LogReason;
	/** Zod issue count when a policy file or request fails validation. */
	issues?: number;
	/** Milliseconds. */
	classifyMs?: number;
	totalMs?: number;
	port?: number;
	settingsSource?: 'profile' | 'local' | 'none';
	/** Old saved keys deleted at start. */
	deleted?: number;
	/** Placeholders shown with their real value on screen (#146). */
	shown?: number;
}

export interface Logger {
	log(level: LogLevel, msg: LogMessage, fields?: LogFields): void;
}

/** Writes JSON lines to stderr (stdout stays free for anything else). */
export function jsonLogger(write: (line: string) => void = (line) => process.stderr.write(line)): Logger {
	return {
		log(level, msg, fields = {}) {
			write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }) + '\n');
		}
	};
}

/**
 * Appends log lines to `path`, starting a new file past `maxBytes` and keeping one older file
 * (`<path>.1`). For the installed agent (#26), which runs for weeks: `SC_LOG_FILE`.
 */
export function rotatingFileWriter(path: string, maxBytes = 10 * 1024 * 1024): (line: string) => void {
	let size = 0;
	try {
		size = statSync(path).size;
	} catch {
		// No file yet.
	}
	return (line) => {
		try {
			if (size >= maxBytes) {
				renameSync(path, `${path}.1`);
				size = 0;
			}
			appendFileSync(path, line, { mode: 0o600 });
			size += Buffer.byteLength(line);
		} catch {
			// Logging must never stop the agent.
		}
	};
}

export const silentLogger: Logger = { log() {} };

/** Keeps records in memory. For tests. */
export function memoryLogger(): Logger & { records: Array<{ level: LogLevel; msg: LogMessage } & LogFields> } {
	const records: Array<{ level: LogLevel; msg: LogMessage } & LogFields> = [];
	return {
		records,
		log(level, msg, fields = {}) {
			records.push({ level, msg, ...fields });
		}
	};
}
