<script lang="ts">
	// "In Claude's answers" (issue #146): whether Claude's chat answers show the person real values
	// in place of placeholders. Only on their own screen: Claude, the saved conversation and this
	// dashboard keep the placeholders. On by default (`Policy.swapBack.display`).
	import { send } from '#lib/send.ts';

	let {
		value,
		canEdit,
		onmessage
	}: {
		value: boolean;
		canEdit: boolean;
		onmessage: (message: string, ok: boolean) => void;
	} = $props();

	let shown = $derived(value);

	async function choose(next: boolean) {
		const previous = shown;
		shown = next;
		const result = await send('swapBackDisplay', { display: next ? 'on' : 'off' });
		if (!result.ok) {
			shown = previous;
			onmessage(result.message, false);
		}
	}
</script>

<div class="flex flex-col gap-2 border-t border-line pt-4">
	<h3 class="font-sans text-[13px] font-semibold tracking-normal">In Claude's answers</h3>
	<label
		class="flex cursor-pointer items-start gap-3 text-sm has-disabled:cursor-default"
		data-testid="swap-back-display"
	>
		<input
			type="checkbox"
			class="mt-1 size-3.5 accent-ink"
			checked={shown}
			disabled={!canEdit}
			onchange={(e) => choose((e.currentTarget as HTMLInputElement).checked)}
		/>
		<span class="flex flex-col gap-1">
			<span class="font-semibold">Show the person the real values</span>
			<span class="text-muted">
				Where Claude's answer has a placeholder, the person sees the real value on their screen.
				Claude still only sees the placeholder. Turn this off to show placeholders instead.
			</span>
		</span>
	</label>
</div>
