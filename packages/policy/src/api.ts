/**
 * The local agent's HTTP API. Claude Code calls it through `http` hooks
 * (`plugin/hooks/hooks.json` must use these exact paths; a test checks this).
 * Each hook endpoint takes the hook's input JSON and returns the hook's output JSON.
 * `GET /v1/session-start` is read by the plugin's SessionStart script (a `command` hook, which
 * can't be `http`) and returns that hook's output JSON.
 */
import * as z from 'zod';
import {
	MessageDisplayInput,
	MessageDisplayOutput,
	PostToolUseInput,
	PostToolUseOutput,
	PreToolUseInput,
	PreToolUseOutput,
	SessionStartOutput,
	UserPromptExpansionInput,
	UserPromptExpansionOutput,
	UserPromptSubmitInput,
	UserPromptSubmitOutput
} from './hooks.ts';

/** Default port. Override with the SC_AGENT_PORT environment variable. */
export const AGENT_DEFAULT_PORT = 4747;

/**
 * How long the agent may spend checking one prompt, tool call or tool output before the policy's
 * fail mode applies (SPEC.md §2a). Room for tier 2 (~1–5 s) while staying far inside Claude Code's
 * 30 s. Each Mac can change it with SC_CHECK_BUDGET_MS; the dashboard shows this default.
 */
export const DEFAULT_CHECK_BUDGET_MS = 8_000;
/** The agent only ever binds to loopback. */
export const AGENT_HOST = '127.0.0.1';

export const HealthResponse = z.strictObject({
	ok: z.boolean(),
	/** Version of the policy the agent is enforcing. */
	policyVersion: z.number().int().nonnegative()
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const AGENT_API = {
	health: { method: 'GET', path: '/health', response: HealthResponse },
	prompt: { method: 'POST', path: '/v1/prompt', request: UserPromptSubmitInput, response: UserPromptSubmitOutput },
	toolInput: { method: 'POST', path: '/v1/tool-input', request: PreToolUseInput, response: PreToolUseOutput },
	toolOutput: { method: 'POST', path: '/v1/tool-output', request: PostToolUseInput, response: PostToolUseOutput },
	/** A typed slash command or skill, before it expands (#42). */
	promptExpansion: {
		method: 'POST',
		path: '/v1/prompt-expansion',
		request: UserPromptExpansionInput,
		response: UserPromptExpansionOutput
	},
	/**
	 * Claude's answer as it streams, for the person's screen only: real values in place of
	 * placeholders when the policy's `swapBack.display` is on (#146).
	 */
	messageDisplay: {
		method: 'POST',
		path: '/v1/message-display',
		request: MessageDisplayInput,
		response: MessageDisplayOutput
	},
	/** For the plugin's SessionStart script: what to tell Claude about placeholders, from the policy (#83). */
	sessionStart: { method: 'GET', path: '/v1/session-start', response: SessionStartOutput }
} as const;
