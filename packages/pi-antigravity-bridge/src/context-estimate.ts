// Context-occupancy floor for stateful agy turns.
//
// agy keeps the conversation server-side, so the per-turn usage the bridge
// reports (agy's billing sums, the derived occupancy, or the ACP synthetic
// prompt estimate) describes only what was SENT this turn, not how big the
// context is. pi reads usage.totalTokens of the last assistant message for
// the footer % and for its auto-compaction trigger; under-reporting it let a
// session grow past the 1M window unnoticed until upstream rejected it.
// The floor estimates the whole pi transcript (system prompt + tools +
// messages) and never lets totalTokens fall below it.

import type { TranscriptContext } from "@earendil-works/pi-ai";

// CJK ideographs, kana, hangul and full-width forms run ~1 token per char on
// both Gemini and Claude tokenizers; everything else ~4 chars per token.
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;
const IMAGE_TOKENS = 1500;
// Metadata that never reaches the model.
const SKIP_KEYS = new Set(["usage", "timestamp", "api", "provider", "model", "stopReason", "responseId", "errorMessage", "thinkingSignature", "textSignature"]);

export function estimateTextTokens(text: string): number {
	const cjk = text.match(CJK)?.length ?? 0;
	return cjk + (text.length - cjk) / 4;
}

function walk(v: unknown): number {
	if (typeof v === "string") return estimateTextTokens(v);
	if (Array.isArray(v)) return v.reduce((n: number, x) => n + walk(x), 0);
	if (v === null || typeof v !== "object") return 0;
	const o = v as Record<string, unknown>;
	if (o.type === "image") return IMAGE_TOKENS;
	let n = 0;
	for (const k in o) if (!SKIP_KEYS.has(k)) n += walk(o[k]);
	return n;
}

/** Estimated tokens pi's transcript occupies, times the calibration scale
 *  (config contextTokenScale; 0 disables the floor). */
export function estimateContextTokens(context: TranscriptContext, scale: number): number {
	if (!(scale > 0)) return 0;
	const c = context as { systemPrompt?: unknown; tools?: unknown; messages?: unknown };
	return Math.ceil((walk(c.systemPrompt) + walk(c.tools) + walk(c.messages)) * scale);
}

/** Raise usage.totalTokens to the floor (plus this turn's output). */
export function applyContextFloor(usage: { output: number; totalTokens: number }, floor: number | undefined): void {
	if (!floor || floor <= 0) return;
	const out = Number.isFinite(usage.output) && usage.output > 0 ? usage.output : 0;
	usage.totalTokens = Math.max(Number.isFinite(usage.totalTokens) ? usage.totalTokens : 0, floor + out);
}
