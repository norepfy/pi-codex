import type { EventBus } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ApiBenefit, type ApiCredits, parseGrants, readCredits, verifiedSpent } from "./credits.ts";
import { accountKey, codexDir, writePrivate } from "./shared.ts";

const marker = () => join(codexDir(), "credits-connection");
export const creditIdentity = (account: string, benefit: ApiBenefit) => accountKey(JSON.stringify([account, benefit.org]));

export async function creditConnection() {
	const revision = await readFile(marker(), "utf8").catch(() => "");
	return { id: /^browse:[0-9a-f]{16}$/.test(revision) ? revision.slice(7) : "", revision };
}

export function browserWarning(error: unknown) {
	switch (error instanceof Error && "code" in error && error.code) {
		case "unavailable": return "Enable one Platform grants reader (such as an up-to-date Pi Browse) and run /reload.";
		case "changed": return "Login or Chrome connection changed. Run /codex credits again.";
		case "offline": return "Chrome disconnected. Check your browser connection.";
		case "profiles": return "Enable the browser extension in only one Chrome profile.";
		case "sign-in": return "Sign in to OpenAI Platform in Chrome.";
		case "organization": return "Select the linked organization in OpenAI Platform.";
		case "unverified": return "Could not verify the Platform credit grants table.";
		default: return "Could not verify Platform. Check your sign-in and billing access.";
	}
}

type Access = { events: EventBus; signal: AbortSignal; current: () => Promise<boolean> };
type Reader = (org: string, signal: AbortSignal) => Promise<{org: string; table: string}>;

// Pi dispatches synchronously. Only broadcast a collector, never the request or result.
function discover(events: EventBus): Reader {
	let collecting = true;
	const offers: Reader[] = [];
	events.emit("openai:platform-grants:v1", (read: Reader) => {
		if (collecting) offers.push(read);
	});
	collecting = false;
	if (offers.length !== 1 || typeof offers[0] !== "function")
		throw Object.assign(Error(), {code:"unavailable"});
	return offers[0];
}

async function verify({signal, current}: Access, revision: string) {
	if (!await current() || (await creditConnection()).revision !== revision)
		throw Object.assign(Error("Login or connection changed"), {code:"changed"});
	signal.throwIfAborted();
}

async function observe(access: Access, benefit: ApiBenefit, revision: string): Promise<ApiCredits> {
	const {events, signal} = access;
	await verify(access, revision);
	const read = discover(events);
	signal.throwIfAborted();
	const result = await read(benefit.org, signal);
	await verify(access, revision);
	if (result?.org !== benefit.org) throw Object.assign(Error(), {code:"organization"});
	const checkedAt = Date.now();
	const grants = typeof result.table === "string" && parseGrants(result.table, benefit, checkedAt);
	if (!grants) throw Object.assign(Error(), {code:"unverified"});
	return { ...benefit, snapshot: { checkedAt, grants }, verified: true };
}

export async function connectCredits(access: Access, account: string, benefit: ApiBenefit, revision: string) {
	const credits = await observe(access, benefit, revision);
	await writePrivate(marker(), "browse:" + creditIdentity(account, benefit), () => verify(access, revision));
	return credits;
}

export async function disconnectCredits() {
	// Absence alone cannot distinguish a new opt-in from one queued before a disconnect.
	await writePrivate(marker(), "off:" + randomUUID());
}

export async function refreshCredits(access: Access, account: string, benefit: ApiBenefit, previous?: ApiCredits): Promise<ApiCredits> {
	const { id, revision } = await creditConnection();
	if (!id || id !== creditIdentity(account, benefit) || benefit.expiresAt <= Date.now()) return readCredits(account, benefit);
	// Only automatic checks pass a previous reading from the same account's shared snapshot.
	if (previous?.org === benefit.org && previous.expiresAt === benefit.expiresAt
		&& previous.periodCents === benefit.periodCents && verifiedSpent(previous)) return previous;
	try {
		return await observe(access, benefit, revision);
	} catch { /* No verified reading: hide the balance and never renew an old timestamp. */ }
	return { ...benefit, stale: true };
}
