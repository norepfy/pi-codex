import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { speeds, type Speed } from "./speed.ts";

type Topic = "quota" | "credits" | "speed";
type Operation = Topic | Speed | "reset";
interface Entrance {
	ctx: ExtensionContext;
	current(): { command?(name: string, input?: string, signal?: AbortSignal): Promise<string> };
}

export function modelTools(pi: ExtensionAPI, local: (op: Operation, ctx: ExtensionContext, signal?: AbortSignal) => Promise<string>) {
	const managed = process.env.PI_SESSION_ENTRY === "managed";
	const entries = new WeakMap<ExtensionContext["sessionManager"], Entrance>();
	if (managed) pi.events.on("pi:session-entry", value => {
		const entry = value as Entrance;
		if (entry?.ctx?.sessionManager && typeof entry.current === "function") entries.set(entry.ctx.sessionManager, entry);
	});

	async function invoke(op: Operation, ctx: ExtensionContext, signal?: AbortSignal) {
		signal?.throwIfAborted();
		if (!managed) return local(op, ctx, signal);
		// Never fall back to the worker's local credentials, UI or settings.
		const origin = entries.get(ctx.sessionManager)?.current();
		if (!origin?.command) throw Error("No active command provider for this session.");
		if (op === "quota" || op === "credits" || op === "reset") return origin.command("codex." + op, undefined, signal);
		return origin.command("codex.fast", op, signal);
	}
	async function run(op: Operation, ctx: ExtensionContext, signal?: AbortSignal) {
		const text = await invoke(op, ctx, signal);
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
				return run(topic, ctx, signal);
			},
		});
		pi.registerTool({
			...discovery, name: "codex_fast", label: "Set Codex speed",
			description: "Set the exact requested Codex speed across sessions; Standard turns Fast off. Never substitute a different tier. Ultrafast requires human confirmation.",
			parameters: Type.Object({ speed: Type.Union(speeds.map(s => Type.Literal(s))) }),
			execute(_id, { speed }, signal, _update, ctx) {
				if (!speeds.includes(speed)) throw Error("Invalid Codex speed.");
				return run(speed, ctx, signal);
			},
		});
		pi.registerTool({
			...discovery, name: "codex_reset", label: "Request a Codex reset",
			description: "Start Codex reset card selection and owner confirmation.",
			parameters: Type.Object({}, { additionalProperties: false }),
			execute: (_id, _args, signal, _update, ctx) => run("reset", ctx, signal),
		});
	};
}
