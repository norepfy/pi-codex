import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { speeds } from "./speed.ts";

type Action = "codex.quota" | "codex.credits" | "codex.fast" | "codex.reset";
interface Entrance {
	ctx: ExtensionContext;
	current(): { command?(name: string, input?: string, signal?: AbortSignal): Promise<string> };
}

export function modelTools(pi: ExtensionAPI, local: (name: Action, input: string | undefined, ctx: ExtensionContext, signal?: AbortSignal) => Promise<string>) {
	const managed = process.env.PI_SESSION_ENTRY === "managed";
	const entries = new WeakMap<ExtensionContext["sessionManager"], Entrance>();
	if (managed) pi.events.on("pi:session-entry", value => {
		const entry = value as Entrance;
		if (entry?.ctx?.sessionManager && typeof entry.current === "function") entries.set(entry.ctx.sessionManager, entry);
	});

	// Resolve the session authority before dispatch; never fall back to worker credentials.
	const invoke: typeof local = !managed ? local : (name, input, ctx, signal) => {
		const origin = entries.get(ctx.sessionManager)?.current();
		if (!origin?.command) throw Error("No active command provider for this session.");
		return origin.command(name, input, signal);
	};
	async function run(name: Action, input: string | undefined, ctx: ExtensionContext, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const text = await invoke(name, input, ctx, signal);
		return { content: [{ type: "text" as const, text }], details: {} };
	}
	const topics = ["quota", "credits", "speed"] as const;
	return () => {
		const discovery = pi.getActiveTools?.().includes("codemode")
			? { exposure: "deferred" as const, namespace: { name: "codex", description: "Codex quota, API balance, Fast mode and reset cards" } }
			: {};
		pi.registerTool({
			...discovery, name: "codex_status", label: "Codex status",
			description: "Read Codex token quota, API credits or Fast mode status.",
			parameters: Type.Object({ topic: Type.Union(topics.map(t => Type.Literal(t))) }),
			execute(_id, { topic }, signal, _update, ctx) {
				if (!topics.includes(topic)) throw Error("Invalid Codex topic.");
				return topic === "speed" ? run("codex.fast", topic, ctx, signal) : run(`codex.${topic}`, undefined, ctx, signal);
			},
		});
		pi.registerTool({
			...discovery, name: "codex_fast", label: "Set Codex speed",
			description: "Set the exact requested Codex speed across sessions; Standard turns Fast off. Never substitute a different tier. Ultrafast requires human confirmation.",
			parameters: Type.Object({ speed: Type.Union(speeds.map(s => Type.Literal(s))) }),
			execute(_id, { speed }, signal, _update, ctx) {
				if (!speeds.includes(speed)) throw Error("Invalid Codex speed.");
				return run("codex.fast", speed, ctx, signal);
			},
		});
		pi.registerTool({
			...discovery, name: "codex_reset", label: "Codex reset cards",
			description: "Omit card to list available Codex resets. Supplying an exact card reference immediately spends that one card to reset rate limits.",
			parameters: Type.Object({ card: Type.Optional(Type.String({ pattern: "^[a-f0-9]{16}$" })) }, { additionalProperties: false }),
			execute: (_id, { card }, signal, _update, ctx) => run("codex.reset", card ?? "list", ctx, signal),
		});
	};
}
