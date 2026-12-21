import {describe, expect, it} from 'vitest';
import {
	agoText,
	parseQuotaSnapshot,
	quotaChip,
	quotaForModel,
	untilText,
} from './quota';

const now = Date.parse('2026-12-12T12:00:00Z');
const inH = (h: number) => new Date(now + h * 3_600_000).toISOString();

const snapshot = parseQuotaSnapshot({
	type: 'quota_update',
	intervalMinutes: 5,
	subscriptions: [
		{
			name: 'claude',
			label: 'Claude',
			source: 'claude-oauth-usage',
			providers: ['etherplay'],
			readAt: new Date(now - 4 * 60_000).toISOString(),
			paidEnabled: false,
			windows: [
				{
					window: 'session',
					usedPercent: 12,
					resetsAt: inH(2),
					projectedPercent: 20,
				},
				{
					window: 'weekly',
					usedPercent: 36,
					resetsAt: inH(84),
					projectedPercent: 72,
				},
				{
					window: 'weekly:Opus',
					usedPercent: 10,
					resetsAt: inH(84),
					projectedPercent: 20,
				},
			],
		},
		{
			name: 'ollama',
			label: 'Ollama',
			source: 'ollama-balance',
			providers: ['ollama'],
			readAt: null,
			error: 'HTTP 401',
			windows: [],
		},
	],
});

describe('parseQuotaSnapshot', () => {
	it('is null for junk', () => {
		expect(parseQuotaSnapshot(null)).toBeNull();
		expect(parseQuotaSnapshot({subscriptions: 'x'})).toBeNull();
	});
	it('keeps the subscriptions', () => {
		expect(snapshot?.subscriptions.map((s) => s.name)).toEqual([
			'claude',
			'ollama',
		]);
	});
});

describe('quotaForModel', () => {
	it('matches the model provider', () => {
		expect(quotaForModel(snapshot, 'etherplay:claude-opus-5-5')?.name).toBe(
			'claude',
		);
		expect(quotaForModel(snapshot, 'ollama:glm-5:cloud')?.name).toBe('ollama');
		expect(quotaForModel(snapshot, 'copilot-gpt:gpt-6')).toBeNull();
		expect(quotaForModel(null, 'etherplay:x')).toBeNull();
	});
});

describe('quotaChip', () => {
	it('shows session and weekly with projections, plus a matching scoped window', () => {
		const sub = quotaForModel(snapshot, 'etherplay:claude-opus-5-5');
		const chip = quotaChip(sub, 'etherplay:claude-opus-5-5', now)!;
		expect(chip.label).toBe('5h 12%→20% · wk 36%→72% · wk Opus 10%→20%');
		expect(chip.tone).toBe('ok');
		expect(chip.title).toContain('Read 4 min ago');
		expect(chip.title).toContain('resets in 2 h');
	});

	it('leaves out a scoped window the model does not use', () => {
		const sub = quotaForModel(snapshot, 'etherplay:claude-sonnet-5');
		expect(quotaChip(sub, 'etherplay:claude-sonnet-5', now)!.label).toBe(
			'5h 12%→20% · wk 36%→72%',
		);
	});

	it('warns when the projection passes 100% and is high when nearly used up', () => {
		const sub = {
			...snapshot!.subscriptions[0]!,
			windows: [
				{
					window: 'weekly',
					usedPercent: 60,
					resetsAt: inH(84),
					projectedPercent: 120,
				},
			],
		};
		expect(quotaChip(sub, 'etherplay:x', now)!.tone).toBe('warn');
		sub.windows[0]!.usedPercent = 95;
		expect(quotaChip(sub, 'etherplay:x', now)!.tone).toBe('high');
	});

	it('shows a ? when the only news is a failure', () => {
		const sub = quotaForModel(snapshot, 'ollama:x');
		const chip = quotaChip(sub, 'ollama:x', now)!;
		expect(chip.label).toBe('Ollama ?');
		expect(chip.title).toContain('HTTP 401');
	});

	it('picks the scoped group of an all-scoped subscription and drops the shared scope', () => {
		const sub = {
			name: 'antigravity',
			label: 'Antigravity',
			source: 'cliproxyapi-antigravity',
			providers: ['antigravity-gemini', 'antigravity-claude'],
			readAt: null,
			windows: [
				{
					window: 'session:Gemini',
					usedPercent: 2,
					resetsAt: inH(3),
					projectedPercent: null,
				},
				{
					window: 'weekly:Gemini',
					usedPercent: 4,
					resetsAt: inH(80),
					projectedPercent: null,
				},
				{
					window: 'session:Claude/GPT',
					usedPercent: 100,
					resetsAt: inH(3),
					projectedPercent: null,
				},
				{
					window: 'weekly:Claude/GPT',
					usedPercent: 50,
					resetsAt: inH(80),
					projectedPercent: null,
				},
			],
		};
		expect(
			quotaChip(sub, 'antigravity-gemini:gemini-4-neon-high', now)!.label,
		).toBe('5h 2% · wk 4%');
		const claude = quotaChip(
			sub,
			'antigravity-claude:claude-opus-5-5-high',
			now,
		)!;
		expect(claude.label).toBe('5h 100% · wk 50%');
		expect(claude.tone).toBe('high');
		expect(quotaChip(sub, 'antigravity-claude:gpt-oss-120b', now)!.label).toBe(
			'5h 100% · wk 50%',
		);
	});

	it('keeps the scope of a lone scoped window in a mixed subscription', () => {
		const sub = {
			...snapshot!.subscriptions[0]!,
			windows: snapshot!.subscriptions[0]!.windows.map((w) =>
				w.window.includes(':') ? w : {...w, usedPercent: null},
			),
		};
		expect(quotaChip(sub, 'etherplay:claude-opus-5-5', now)!.label).toBe(
			'wk Opus 10%→20%',
		);
	});

	it('is null without a subscription', () => {
		expect(quotaChip(null, 'x:y', now)).toBeNull();
	});
});

describe('time texts', () => {
	it('formats', () => {
		expect(untilText(inH(0.5), now)).toBe('in 30 min');
		expect(untilText(inH(3.5), now)).toBe('in 3 h 30 min');
		expect(untilText(inH(52), now)).toBe('in 2 d 4 h');
		expect(agoText(new Date(now - 20_000).toISOString(), now)).toBe('just now');
		expect(agoText(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe(
			'3 h ago',
		);
	});
});
