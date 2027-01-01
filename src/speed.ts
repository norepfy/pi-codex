import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { codexDir, writePrivate } from "./shared.ts";

export const speeds = ["Standard", "Fast", "Ultrafast"] as const;
export type Speed = typeof speeds[number];

// Verified against public official docs (2026-12-31):
// - https://developers.openai.com/api/docs/pricing (API Fast & Ultrafast tables)
// - https://learn.chatgpt.com/docs/pricing?codex-pricing-speed=fast#speed-multipliers (Codex speed multipliers)
// - https://developers.openai.com/codex/speed/ (Codex speed options & plan/workspace notes)
// - https://developers.openai.com/api/docs/guides/ultrafast-mode
// - https://developers.openai.com/api/docs/guides/fast-mode
// These are channel-specific model capabilities, not a guarantee of plan, workspace, or account access.
const ultrafast = new Set(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol"]);
const codexFast = new Set([
	...ultrafast, "gpt-6.3-astra", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna",
]);
const apiFast = new Set([
	...codexFast,
	"gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4", "gpt-5.4-mini",
	"gpt-5.2", "gpt-5.1", "gpt-4.1", "gpt-4.1-mini", "gpt-4o", "gpt-4o-mini",
]);

export type SpeedChannel = "api" | "codex";

export function speedChannel(model: ExtensionContext["model"]): SpeedChannel | undefined {
	if (!model) return;
	if (model.provider === "openai" && model.api === "openai-responses") return "api";
	if (model.provider === "openai-codex" && model.api === "openai-codex-responses") return "codex";
}

/** Highest supported speed at or below the saved preference: Ultrafast → Fast → Standard. */
export function effectiveSpeed(speed: Speed, model: ExtensionContext["model"], id = model?.id): Speed {
	const channel = speedChannel(model);
	if (speed === "Standard" || !channel || !id) return "Standard";
	const base = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
	if (speed === "Ultrafast" && ultrafast.has(base)) return "Ultrafast";
	return (channel === "codex" ? codexFast : apiFast).has(base) ? "Fast" : "Standard";
}

/** Whether the exact requested speed is directly supported for this model and provider/API. */
export function supportsSpeed(speed: Speed, model: ExtensionContext["model"], id = model?.id): boolean {
	return effectiveSpeed(speed, model, id) === speed;
}

/**
 * Request `service_tier` for the effective speed.
 * Priority was renamed Fast on July 30, 2026; OpenAI documents "priority" and "fast" as equivalent.
 */
export function serviceTier(speed: Speed, model: ExtensionContext["model"], id = model?.id): "ultrafast" | "priority" | undefined {
	const effective = effectiveSpeed(speed, model, id);
	if (effective === "Ultrafast") return "ultrafast";
	if (effective === "Fast") return "priority";
	return undefined;
}

async function readSpeed(file: string): Promise<Speed | undefined> {
	try {
		const settings = JSON.parse(await readFile(file, "utf8"));
		return speeds.find(speed => speed === settings?.speed);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? "Standard" : undefined;
	}
}

export function speedSettings() {
	const dir = codexDir();
	const file = join(dir, "settings.json");
	let onChange: ((speed: Speed) => void) | undefined;
	let pending: Promise<void> | undefined;
	let dirty = false;
	let current: Speed | undefined;

	// Startup, local writes and file events can overlap. Publish only the latest read.
	function reload() {
		dirty = true;
		return pending ??= (async () => {
			try {
				while (dirty) {
					dirty = false;
					const speed = await readSpeed(file);
					if (!dirty) {
						current = speed;
						onChange?.(speed ?? "Standard");
					}
				}
			} finally {
				pending = undefined;
			}
		})();
	}

	return {
		async start(apply: (speed: Speed) => void) {
			onChange = apply;
			await mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => {});
		},
		reload,
		current: () => current,
		async save(speed: Speed, check: () => Promise<void>) {
			await writePrivate(file, JSON.stringify({ speed }) + "\n", check);
			await reload();
		},
		close() {
			onChange = undefined;
		},
	};
}
