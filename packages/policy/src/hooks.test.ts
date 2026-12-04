import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_API, AGENT_DEFAULT_PORT, AGENT_HOST } from './api.ts';
import {
	MessageDisplayInput,
	MessageDisplayOutput,
	PostToolUseInput,
	PostToolUseOutput,
	PreToolUseInput,
	PreToolUseOutput,
	UserPromptSubmitInput,
	UserPromptSubmitOutput
} from './hooks.ts';

const common = { session_id: 's1', cwd: '/repo', transcript_path: '/tmp/t.jsonl' };

describe('hook inputs', () => {
	it('parse real-looking inputs and keep unknown fields', () => {
		const p = UserPromptSubmitInput.parse({ ...common, hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
		expect(p.transcript_path).toBe('/tmp/t.jsonl');
		expect(
			PreToolUseInput.safeParse({
				...common,
				hook_event_name: 'PreToolUse',
				tool_name: 'Read',
				tool_input: { file_path: '/repo/a.ts' },
				tool_use_id: 't1'
			}).success
		).toBe(true);
		expect(
			PostToolUseInput.safeParse({
				...common,
				hook_event_name: 'PostToolUse',
				tool_name: 'Bash',
				tool_input: { command: 'ls' },
				tool_response: { stdout: 'a.ts', stderr: '' },
				tool_use_id: 't2'
			}).success
		).toBe(true);
	});

	it('rejects the wrong hook event', () => {
		expect(UserPromptSubmitInput.safeParse({ ...common, hook_event_name: 'PreToolUse', prompt: 'x' }).success).toBe(false);
	});
});

describe('hook outputs', () => {
	it('accept "allow" ({}) for every hook', () => {
		for (const s of [UserPromptSubmitOutput, PreToolUseOutput, PostToolUseOutput]) {
			expect(s.safeParse({}).success).toBe(true);
		}
	});

	it('accept a privacy-preserving prompt block', () => {
		expect(
			UserPromptSubmitOutput.safeParse({
				decision: 'block',
				reason: 'Safe Context: 2 items need to be made safe.',
				hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true }
			}).success
		).toBe(true);
	});

	it('accept a tool deny and a tool output rewrite', () => {
		expect(
			PreToolUseOutput.safeParse({
				hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'r' }
			}).success
		).toBe(true);
		expect(
			PostToolUseOutput.safeParse({
				hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { stdout: '[removed]' } }
			}).success
		).toBe(true);
	});

	it('reject typos and misplaced fields', () => {
		// suppressOriginalPrompt belongs inside hookSpecificOutput
		expect(UserPromptSubmitOutput.safeParse({ decision: 'block', suppressOriginalPrompt: true }).success).toBe(false);
		expect(PreToolUseOutput.safeParse({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'block' } }).success).toBe(false);
		expect(PostToolUseOutput.safeParse({ hookSpecificOutput: { hookEventName: 'PreToolUse' } }).success).toBe(false);
	});
});

describe('MessageDisplay (#146)', () => {
	const input = {
		...common,
		hook_event_name: 'MessageDisplay',
		turn_id: 'turn-1',
		message_id: 'msg-1',
		index: 0,
		final: false,
		delta: 'Renewing soon: ⟪customer_name_1⟫\n'
	};

	it('parses the input Claude Code 2.1.302 sends', () => {
		expect(MessageDisplayInput.parse(input).delta).toBe(input.delta);
		expect(MessageDisplayInput.safeParse({ ...input, index: -1 }).success).toBe(false);
		expect(MessageDisplayInput.safeParse({ ...input, final: undefined }).success).toBe(false);
	});

	it('answers with the text to show, or nothing', () => {
		expect(MessageDisplayOutput.safeParse({}).success).toBe(true);
		const out = { hookSpecificOutput: { hookEventName: 'MessageDisplay', displayContent: 'Renewing soon: Northwind\n' } };
		expect(MessageDisplayOutput.safeParse(out).success).toBe(true);
		expect(
			MessageDisplayOutput.safeParse({ hookSpecificOutput: { hookEventName: 'MessageDisplay', text: 'x' } }).success
		).toBe(false);
	});
});

describe('plugin hooks.json matches the agent API', () => {
	const hooks = JSON.parse(readFileSync(join(import.meta.dirname, '../../../plugin/hooks/hooks.json'), 'utf8')).hooks;
	const urlFor = (event: string) => hooks[event][0].hooks[0].url;
	const base = `http://${AGENT_HOST}:${AGENT_DEFAULT_PORT}`;

	it('uses the right URL for each hook', () => {
		expect(urlFor('UserPromptSubmit')).toBe(base + AGENT_API.prompt.path);
		expect(urlFor('PreToolUse')).toBe(base + AGENT_API.toolInput.path);
		expect(urlFor('PostToolUse')).toBe(base + AGENT_API.toolOutput.path);
		expect(urlFor('UserPromptExpansion')).toBe(base + AGENT_API.promptExpansion.path);
		expect(urlFor('MessageDisplay')).toBe(base + AGENT_API.messageDisplay.path);
	});

	it('fails closed where it matters', () => {
		expect(hooks.UserPromptSubmit[0].hooks[0].onFailure).toBe('block');
		expect(hooks.PreToolUse[0].hooks[0].onFailure).toBe('block');
	});
});
