import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { accountKey, codexDir, writePrivate } from "./shared.ts";

export interface ApiBenefit {
	org: string;
	expiresAt: number;
	periodCents?: number;
}

interface Grant {
	cents: number;
	issuedCents: number;
	expiresAt: number | null;
	dateOnly?: true;
}

interface CreditSnapshot {
	checkedAt: number;
	grants: Grant[];
	incomplete?: true;
}

export interface ApiCredits extends ApiBenefit {
	stale?: boolean;
	verified?: boolean;
	snapshot?: CreditSnapshot;
}

/** A new period can appear before its grant posts. Require a matching grant, not just a zero sum. */
export function verifiedSpent(credits: ApiCredits): boolean {
	const grants = credits.snapshot?.grants;
	return credits.verified === true && !credits.stale && !credits.snapshot?.incomplete && Array.isArray(grants)
		&& grants.every(g => g?.cents === 0)
		&& grants.some(g => g.expiresAt === credits.expiresAt && g.issuedCents > 0
			&& (credits.periodCents === undefined || g.issuedCents === credits.periodCents));
}

interface Link {
	source_account_id: string;
	destination_type: string;
	destination_account_id: string;
	state: string;
}

/** ChatGPT knows the benefit period, NOT the unspent balance. Never use period_credit_amount_usd as a balance. */
export async function linkedBenefit(account: string, get: (path: string) => Promise<unknown>): Promise<ApiBenefit | undefined> {
	const path = "/product-account-links/accounts/" + encodeURIComponent(account);
	const [links, promo] = await Promise.all([
		get(path + "?destination_types=api_org") as Promise<{ links?: Link[] }>,
		get(path + "/benefits/chatgpt_api_credits_promo?destination_type=api_org") as Promise<{
			benefit?: { currency?: string; expires_at?: string; period_credit_amount_usd?: string | number };
		}>,
	]);
	const active = links.links?.filter(link => link.source_account_id === account
		&& link.destination_type === "api_org" && link.state === "active");
	if (active?.length !== 1 || promo.benefit?.currency !== "USD") return;
	const org = active[0].destination_account_id;
	const expiresAt = Date.parse(promo.benefit.expires_at ?? "");
	if (typeof org !== "string" || !/^org-[\w-]+$/.test(org) || !Number.isFinite(expiresAt)) return;
	const amount = promo.benefit.period_credit_amount_usd;
	const periodCents = Math.round(Number(amount) * 100);
	return /^\d+(\.\d{1,2})?$/.test(String(amount)) && Number.isSafeInteger(periodCents) && periodCents > 0
		? { org, expiresAt, periodCents } : { org, expiresAt };
}

const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dollars = /^(?:US)?\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/;
const money = (text: string) => dollars.test(text) ? Number(text.replace(/[,.$A-Z]/g, "")) : NaN;
// Keep table boundaries strict. A complete row with an unverifiable amount
// or expiry affects the total, not the other independently verifiable rows.
const grantRow = /^[A-Z][a-z]{2} \d{1,2}, \d{4}\s+(Available|Inactive|Expired|Exhausted|Used)\s+(\S+?)\s*\/\s*(\S+)\s+(.+)$/;

/** Only accept the Credit Grants table, never its page-wide spent / issued summary. */
export function parseGrants(text: string, benefit: ApiBenefit, now: number): CreditSnapshot | undefined {
	const rows = text.trim().split(/\r?\n/);
	const header = rows.findIndex(row => /^Received\s+State\s+Balance\s+Expires$/i.test(row.trim()));
	if (header < 0 || header === rows.length - 1 || benefit.expiresAt <= now) return;
	const grants: Grant[] = [];
	const candidates: Grant[] = [];
	let incomplete = false;
	const benefitDay = date.format(benefit.expiresAt);
	const today = date.format(now);
	for (const row of rows.slice(header + 1)) {
		if (!row.trim()) continue;
		const fields = row.trim().match(grantRow);
		if (!fields) return;
		const [, status, remaining, issued, end] = fields;
		const cents = money(remaining);
		const issuedCents = money(issued);
		if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(issuedCents) || cents > issuedCents) {
			incomplete = true;
			continue;
		}
		// Platform also labels spent grants Inactive. Keep only zero balances expiring this period.
		const spent = (status === "Inactive" || status === "Exhausted" || status === "Used") && !cents && end === benefitDay;
		if (!issuedCents || (status !== "Available" && !spent)) continue;
		const expiresAt = end === "-" ? null : Date.parse(end);
		if (expiresAt !== null && (!Number.isFinite(expiresAt) || date.format(expiresAt) !== end ||
			(cents > 0 && expiresAt <= now && end !== today))) {
			incomplete = true;
			continue;
		}
		if (!cents && expiresAt !== null && expiresAt <= now && end !== benefitDay) continue;
		const grant: Grant = { cents, issuedCents, expiresAt };
		if (expiresAt !== null) grant.dateOnly = true;
		grants.push(grant);
		if (end === benefitDay && (benefit.periodCents === undefined || issuedCents === benefit.periodCents))
			candidates.push(grant);
	}
	// Only a uniquely matched subscription grant has a time of day.
	if (candidates.length === 1) {
		candidates[0].expiresAt = benefit.expiresAt;
		delete candidates[0].dateOnly;
	}
	if (incomplete && !grants.length) return;
	return { checkedAt: now, grants, incomplete: incomplete || undefined };
}

const file = () => join(codexDir(), "api-credits.json");
export const creditKey = (account: string, benefit: ApiBenefit) => accountKey(JSON.stringify([account, benefit.org, benefit.expiresAt]));

export async function readCredits(account: string, benefit: ApiBenefit): Promise<ApiCredits> {
	try {
		return decodeCredits(account, benefit, await readFile(file(), "utf8"));
	} catch { return benefit; }
}

export function decodeCredits(account: string, benefit: ApiBenefit, json: string): ApiCredits {
	try {
		const saved = JSON.parse(json);
		if (saved.manual === true && saved.key === creditKey(account, benefit) && Number.isFinite(saved.checkedAt) && saved.checkedAt <= Date.now()
			&& (saved.incomplete === undefined || saved.incomplete === true)
			&& Array.isArray(saved.grants) && saved.grants.every((g: Grant) => Number.isSafeInteger(g.cents)
				&& g.cents >= 0 && (g.expiresAt === null || Number.isFinite(g.expiresAt))
				&& (g.dateOnly === undefined || g.dateOnly === true)
				&& Number.isSafeInteger(g.issuedCents) && g.issuedCents > 0 && g.cents <= g.issuedCents)) {
			const stale = Date.now() - saved.checkedAt > 5 * 60_000;
			return { ...benefit, stale, snapshot: { grants: saved.grants, checkedAt: saved.checkedAt, incomplete: saved.incomplete } };
		}
	} catch { /* No matching import. */ }
	return benefit;
}

export async function saveCredits(account: string, benefit: ApiBenefit, snapshot: CreditSnapshot) {
	await writePrivate(file(), JSON.stringify({ key: creditKey(account, benefit), manual: true, ...snapshot }));
}
