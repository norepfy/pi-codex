import type { EventBus } from "@earendil-works/pi-coding-agent";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { type ApiBenefit, type ApiCredits, parseGrants, readCredits, verifiedSpent } from "./credits.ts";
import { accountKey, codexDir, writePrivate } from "./shared.ts";

const marker = () => join(codexDir(), "credits-connection");
export const creditIdentity = (account: string, benefit: ApiBenefit) => accountKey(JSON.stringify([account, benefit.org]));

export async function creditConnection() {
	const value = await readFile(marker(), "utf8").catch(() => "");
	return /^browse:[0-9a-f]{16}$/.test(value) ? value.slice(7) : "";
}

export function browserWarning(error: unknown) {
	switch (error instanceof Error && "code" in error && error.code) {
		case "unavailable": return "Enable one Platform grants reader (such as an up-to-date Pi Browse) and run /reload.";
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

async function observe({events, signal, current}: Access, benefit: ApiBenefit): Promise<ApiCredits> {
	if (!await current()) throw Error("Login changed");
	signal.throwIfAborted();
	const read = discover(events);
	signal.throwIfAborted();
	const result = await read(benefit.org, signal);
	if (!await current()) throw Error("Login changed");
	signal.throwIfAborted();
	if (result?.org !== benefit.org) throw Object.assign(Error(), {code:"organization"});
	const checkedAt = Date.now();
	const grants = typeof result.table === "string" && parseGrants(result.table, benefit, checkedAt);
	if (!grants) throw Object.assign(Error(), {code:"unverified"});
	return { ...benefit, snapshot: { checkedAt, grants }, verified: true };
}

export async function connectCredits(access: Access, account: string, benefit: ApiBenefit) {
	// Another session may have connected since this menu opened.
	if (await creditConnection()) throw Error("Connection changed");
	const credits = await observe(access, benefit);
	access.signal.throwIfAborted();
	await writePrivate(marker(), "browse:" + creditIdentity(account, benefit));
	return credits;
}

export async function disconnectCredits() {
	await rm(marker(), { force: true });
}

export async function refreshCredits(access: Access, account: string, benefit: ApiBenefit, previous?: ApiCredits): Promise<ApiCredits> {
	const id = await creditConnection();
	if (!id || id !== creditIdentity(account, benefit) || benefit.expiresAt <= Date.now()) return readCredits(account, benefit);
	// Only automatic checks pass a previous reading from the same account's shared snapshot.
	if (previous?.org === benefit.org && previous.expiresAt === benefit.expiresAt
		&& previous.periodCents === benefit.periodCents && verifiedSpent(previous)) return previous;
	try {
		const credits = await observe(access, benefit);
		if (id === await creditConnection()) return credits;
	} catch { /* No verified reading: hide the balance and never renew an old timestamp. */ }
	return { ...benefit, stale: true };
}
