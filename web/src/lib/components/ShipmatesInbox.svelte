<script lang="ts">
	/**
	 * shipmates' attention inbox (wherever ADR 0023): the questions sessions
	 * raised for the human (`human_ask`), blocking ones first. Answering here is
	 * a HUMAN act: the server records it as the human's answer (channel `web`)
	 * and delivers it to the asking session, which may be waiting on it.
	 *
	 * The inbox is live (`shipmates_update` frames): an item answered elsewhere
	 * (a terminal, Telegram, another device) disappears here on its own.
	 *
	 * The list stays compact: each question is clamped to three lines, and a
	 * tap on it (or "Read ⤢") opens the reader (ShipmatesReader.svelte), which
	 * shows it large. A long question (core/shipmates-reader.ts) is answered
	 * there; a short one keeps its option chips and answer field here.
	 *
	 * Below the questions, "Your turn" (core/your-turn.ts): sessions whose
	 * web-started run finished, or that an assistant notification points at
	 * (agent-started ones included), and that the human has not replied to yet,
	 * with the end of their last reply (or the notification). A tap opens the session; ✕ dismisses it. It
	 * works without shipmates (it is a wherever flag).
	 *
	 * Three tabs: Now (all of the above), Later (questions and "your turn" rows
	 * the human filed with 🕑 to decide on later: still open, out of the Now
	 * list and every count; ↩ moves one back) and Starred (starred sessions,
	 * core/starred.ts). The Later flag is server-side (ShipmatesService.setLater,
	 * session-your-turn.ts), so it is the same on every device.
	 */
	import {
		dismissYourTurn,
		readOnlySessionFolders,
		sessionFolders,
		setSessionStarred,
		setYourTurnLater,
		shipmatesStore,
	} from '$lib/session-store';
	import {yourTurnRows} from '$lib/core/your-turn';
	import {starredRows} from '$lib/core/starred';
	import StateDot from './StateDot.svelte';
	import {answerShipmatesItem, setShipmatesItemLater} from '$lib/wherever';
	import type {ShipmatesInboxItem} from '$lib/core/shipmates';
	import {isLongQuestion, openReader} from '$lib/core/shipmates-reader';

	let {onOpened}: {onOpened?: () => void} = $props();

	type Tab = 'now' | 'later' | 'starred';
	let tab = $state<Tab>('now');

	let allFolders = $derived([
		...$sessionFolders.folders,
		...$readOnlySessionFolders.folders,
	]);
	let openQuestionFiles = $derived(
		new Set(
			$shipmatesStore.inbox.filter((i) => !i.later).map((i) => i.sessionFile),
		),
	);
	let allYourTurn = $derived(yourTurnRows(allFolders, openQuestionFiles));
	let starred = $derived(starredRows(allFolders));
	// The tab's view of both lists: Now shows what is not filed under Later.
	let items = $derived(
		$shipmatesStore.inbox.filter((i) => !!i.later === (tab === 'later')),
	);
	let yourTurn = $derived(
		allYourTurn.filter((r) => r.later === (tab === 'later')),
	);
	let laterCount = $derived(
		$shipmatesStore.inbox.filter((i) => i.later).length +
			allYourTurn.filter((r) => r.later).length,
	);
	let nowCount = $derived(
		$shipmatesStore.inbox.length + allYourTurn.length - laterCount,
	);

	function openSession(id: string) {
		window.location.hash = encodeURIComponent(id);
		onOpened?.();
	}

	let drafts = $state<Record<string, string>>({});
	let sending = $state<Record<string, boolean>>({});
	let errors = $state<Record<string, string>>({});

	async function answer(item: ShipmatesInboxItem, text: string) {
		const trimmed = text.trim();
		if (!trimmed || sending[item.id]) return;
		sending[item.id] = true;
		errors[item.id] = '';
		const r = await answerShipmatesItem(item.id, trimmed);
		sending[item.id] = false;
		if (r.ok) drafts[item.id] = '';
		else errors[item.id] = r.error;
	}

	function openAsker(item: ShipmatesInboxItem) {
		if (!item.sessionId) return;
		// The page's hashchange handler opens it, as a notification tap does.
		window.location.hash = encodeURIComponent(item.sessionId);
		onOpened?.();
	}

	function ago(ms: number): string {
		const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
		if (s < 60) return 'just now';
		if (s < 3600) return `${Math.round(s / 60)} min ago`;
		if (s < 86400) return `${Math.round(s / 3600)} h ago`;
		return `${Math.round(s / 86400)} d ago`;
	}
</script>

{#snippet laterButton(later: boolean, onclick: () => void, what: string)}
	<button
		type="button"
		class="flex-shrink-0 rounded px-1 text-xs text-brand-text-muted hover:bg-brand-surface-3 hover:text-brand-text"
		title={later
			? 'Back to Now'
			: 'Decide later: move it to the Later tab (still open, not counted)'}
		aria-label={later ? `Move ${what} back to Now` : `Move ${what} to Later`}
		{onclick}>{later ? '↩' : '🕑'}</button
	>
{/snippet}

<div class="flex h-full flex-col">
	<div
		class="flex flex-shrink-0 gap-1 border-b border-brand-border/30 px-2 py-1.5"
		role="tablist"
	>
		{#each [['now', 'Now', nowCount], ['later', 'Later', laterCount], ['starred', 'Starred', starred.length]] as const as [id, label, count] (id)}
			<button
				type="button"
				role="tab"
				aria-selected={tab === id}
				class="rounded px-2 py-0.5 text-xs transition-colors {tab === id
					? 'bg-brand-surface-3 text-brand-text'
					: 'text-brand-text-muted hover:text-brand-text'}"
				onclick={() => (tab = id)}
				>{id === 'starred'
					? '★ '
					: id === 'later'
						? '🕑 '
						: ''}{label}{#if count > 0}
					<span class="ml-0.5 text-[10px] text-brand-text-muted">{count}</span
					>{/if}</button
			>
		{/each}
	</div>
	<div class="min-h-0 flex-1 overflow-y-auto">
		{#if tab === 'starred'}
			{#if starred.length === 0}
				<div class="p-3 text-xs text-brand-text-muted">
					No starred sessions. Star a session (☆ in the session list or the
					session menu) to come back to it; it shows up here.
				</div>
			{:else}
				{#each starred as row (row.session.path)}
					<div
						class="group flex items-start gap-2 border-b border-brand-border/30 px-3 py-2"
					>
						<button
							type="button"
							class="flex min-w-0 flex-1 flex-col text-left"
							title="Open the session"
							onclick={() => openSession(row.session.id)}
						>
							<span
								class="flex items-center gap-1.5 text-[11px] text-brand-text-muted"
							>
								<span class="truncate text-[13px] text-brand-text"
									>{row.label}</span
								>
								<span class="flex-shrink-0">· {row.folderName}</span>
								{#if row.at}
									<span class="ml-auto flex-shrink-0">{ago(row.at)}</span>
								{/if}
							</span>
						</button>
						<button
							type="button"
							class="flex-shrink-0 rounded px-1 text-xs text-amber-400 hover:bg-brand-surface-3"
							title="Unstar"
							aria-label="Unstar {row.label}"
							onclick={() =>
								setSessionStarred(row.session.path, false).catch(() => {})}
							>★</button
						>
					</div>
				{/each}
			{/if}
		{:else if items.length === 0 && yourTurn.length === 0}
			<div class="p-3 text-xs text-brand-text-muted">
				{#if tab === 'later'}
					Nothing set aside. Tap 🕑 on a question or a finished turn in Now to
					decide on it later: it waits here, out of the counts, until you answer
					it or move it back (↩).
				{:else}
					Nothing needs you right now{laterCount > 0
						? ` (${laterCount} in Later)`
						: ''}. Questions sessions raise with
					<code class="text-brand-blue">human_ask</code>, sessions that finished
					a turn you started, and sessions a notification points at, show up
					here.
				{/if}
			</div>
		{:else}
			{#each items as item (item.id)}
				{@const long = isLongQuestion(item)}
				<div class="border-b border-brand-border/30 px-3 py-2">
					<div
						class="flex items-center gap-1.5 text-[11px] text-brand-text-muted"
					>
						{#if item.blocking}
							<span
								class="rounded bg-amber-500/20 px-1 text-amber-400"
								title="The session is waiting for this answer">waiting</span
							>
						{/if}
						<button
							type="button"
							class="truncate hover:text-brand-text disabled:cursor-default disabled:hover:text-brand-text-muted"
							disabled={!item.sessionId}
							title={item.sessionId
								? 'Open the asking session'
								: item.sessionFile}
							onclick={() => openAsker(item)}>{item.from} →</button
						>
						{#if item.onBehalfOf > 0}
							<span title="This question merges questions from other sessions"
								>(for {item.onBehalfOf})</span
							>
						{/if}
						<span class="ml-auto flex-shrink-0">{ago(item.createdAt)}</span>
						{@render laterButton(
							!!item.later,
							() => setShipmatesItemLater(item.id, !item.later),
							'this question',
						)}
					</div>
					<button
						type="button"
						class="mt-1 line-clamp-3 w-full text-left text-[13px] leading-snug whitespace-pre-wrap text-brand-text"
						title="Read the whole question"
						onclick={() => openReader(item.id)}
					>
						{item.question}
					</button>
					{#if long}
						<div class="mt-1.5 flex items-center gap-2">
							<button
								type="button"
								onclick={() => openReader(item.id)}
								class="rounded-md bg-brand-blue px-2.5 py-1 text-xs text-white transition-opacity hover:opacity-90"
								>Read ⤢</button
							>
							{#if item.options?.length}
								<span class="text-[11px] text-brand-text-muted"
									>{item.options.length} option{item.options.length === 1
										? ''
										: 's'}</span
								>
							{/if}
						</div>
					{:else}
						{#if item.options?.length}
							<div class="mt-1.5 flex flex-wrap gap-1">
								{#each item.options as option, i (i)}
									<button
										type="button"
										disabled={sending[item.id]}
										onclick={() => answer(item, option)}
										class="rounded border border-brand-border bg-brand-surface-2 px-2 py-0.5 text-xs text-brand-text transition-colors hover:bg-brand-surface-3 disabled:opacity-50"
										>{option}</button
									>
								{/each}
							</div>
						{/if}
						<form
							class="mt-1.5 flex gap-1.5"
							onsubmit={(e) => {
								e.preventDefault();
								void answer(item, drafts[item.id] ?? '');
							}}
						>
							<input
								type="text"
								bind:value={drafts[item.id]}
								placeholder={item.options?.length
									? 'or type an answer'
									: 'your answer'}
								class="min-w-0 flex-1 rounded border border-brand-border bg-brand-surface-2 px-2 py-1 text-xs text-brand-text placeholder-brand-text-muted focus:border-brand-blue focus:outline-none"
							/>
							<button
								type="submit"
								disabled={sending[item.id] || !(drafts[item.id] ?? '').trim()}
								class="rounded border border-brand-border bg-brand-surface-2 px-2 py-1 text-xs text-brand-text transition-colors hover:bg-brand-surface-3 disabled:opacity-50"
								>{sending[item.id] ? '…' : 'Answer'}</button
							>
							<button
								type="button"
								onclick={() => openReader(item.id)}
								title="Read the whole question"
								class="rounded border border-brand-border bg-brand-surface-2 px-2 py-1 text-xs text-brand-text transition-colors hover:bg-brand-surface-3"
								>⤢</button
							>
						</form>
					{/if}
					{#if errors[item.id]}
						<div class="selectable mt-1 text-[10px] text-rose-400">
							{errors[item.id]}
						</div>
					{/if}
				</div>
			{/each}
			{#if yourTurn.length > 0}
				<div
					class="px-3 pt-2 pb-1 text-[10px] font-semibold tracking-wide text-brand-text-muted uppercase"
				>
					Your turn
				</div>
				{#each yourTurn as row (row.session.path)}
					<div
						class="group flex items-start gap-2 border-b border-brand-border/30 px-3 py-2"
					>
						<button
							type="button"
							class="flex min-w-0 flex-1 flex-col text-left"
							title="Open the session"
							onclick={() => openSession(row.session.id)}
						>
							<span
								class="flex items-center gap-1.5 text-[11px] text-brand-text-muted"
							>
								<StateDot dot="your-turn" />
								<span class="truncate text-brand-text">{row.label}</span>
								<span class="flex-shrink-0">· {row.folderName}</span>
								<span class="ml-auto flex-shrink-0">{ago(row.at)}</span>
							</span>
							{#if row.preview}
								<span
									class="mt-1 line-clamp-3 text-[12px] leading-snug text-brand-text-muted"
									>{row.preview}</span
								>
							{/if}
						</button>
						{@render laterButton(
							row.later,
							() =>
								setYourTurnLater(row.session.path, !row.later).catch(() => {}),
							row.label,
						)}
						<button
							type="button"
							class="flex-shrink-0 rounded px-1 text-xs text-brand-text-muted hover:bg-brand-surface-3 hover:text-brand-text"
							title="Dismiss: seen, nothing to answer"
							aria-label="Dismiss {row.label}"
							onclick={() => dismissYourTurn(row.session.path).catch(() => {})}
							>✕</button
						>
					</div>
				{/each}
			{/if}
		{/if}
	</div>
</div>
