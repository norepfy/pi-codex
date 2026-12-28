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
const columns = ["received", "state", "balance", "expires"];
const englishDay = "[A-Z][a-z]{2} \\d{1,2}, \\d{4}";
const day = "(?:" + englishDay + "|\\d{4}-\\d{2}-\\d{2})";
const flatRow = new RegExp("^(" + day + ")\\s+(.+?)\\s+(\\S+\\s*/\\s*\\S+)\\s+(.+)$");

function columnOrder(header: unknown): number[] | undefined {
	if (!Array.isArray(header) || header.length !== columns.length || !header.every(cell => typeof cell === "string")) return;
	const names = header.map(cell => cell.trim().toLowerCase());
	const order = columns.map(name => names.indexOf(name));
	if (order.every(i => i >= 0)) return order;
}

function calendarDay(text: string): number {
	const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	if (iso) {
		const [, y, m, d] = iso;
		const date = new Date(Number(y), Number(m) - 1, Number(d));
		return date.getFullYear() === Number(y) && date.getMonth() === Number(m) - 1 && date.getDate() === Number(d)
			? date.getTime() : NaN;
	}
	const time = Date.parse(text);
	return Number.isFinite(time) && date.format(time) === text ? time : NaN;
}

/** Browser replies preserve table and cell boundaries. Never combine tables. */
export function parseGrantTables(tables: unknown, benefit: ApiBenefit, now: number): CreditSnapshot | undefined {
	if (!Array.isArray(tables)) return;
	const candidates = tables.filter(table => Array.isArray(table) && columnOrder(table[0]));
	if (candidates.length !== 1) return;
	const [header, ...rows] = candidates[0];
	return parseRows(rows, columnOrder(header)!, benefit, now);
}

/** Manual import: favor pasted TSV, then accept the plain-text copy of the same table. */
export function parseGrants(text: string, benefit: ApiBenefit, now: number): CreditSnapshot | undefined {
	if (text.length > 32000) return;
	const lines = text.split(/\r?\n/);
	const headers = lines.flatMap((line, i) => {
		const tabbed = line.includes("\t");
		const order = columnOrder(tabbed ? line.split("\t") : line.trim().split(/\s+/));
		const canonical = order?.every((col, j) => col === j);
		return order && (tabbed || canonical) ? [{ i, canonical, order }] : [];
	});
	if (headers.length !== 1) return;
	const [{ i, canonical, order }] = headers;
	const rows = lines.slice(i + 1).filter(line => line.trim() || line.includes("\t")).map(line => line.includes("\t")
		? line.split("\t") : canonical ? flatRow.exec(line.trim())?.slice(1) : undefined);
	return parseRows(rows, order, benefit, now);
}

function parseRows(rows: unknown[], order: number[], benefit: ApiBenefit, now: number): CreditSnapshot | undefined {
	if (!rows.length || benefit.expiresAt <= now) return;
	const grants: Grant[] = [];
	const candidates: Grant[] = [];
	let incomplete = false;
	const benefitDay = date.format(benefit.expiresAt);
	const today = date.format(now);
	for (const row of rows) {
		if (!Array.isArray(row) || row.length !== columns.length || !row.every(cell => typeof cell === "string")) {
			incomplete = true;
			continue;
		}
		const [received, status, balance, end] = order.map(i => row[i].trim());
		const amounts = balance.split("/").map((s: string) => money(s.trim()));
		const [cents, issuedCents] = amounts;
		const expiresAt = end === "-" ? null : calendarDay(end);
		if (!Number.isFinite(calendarDay(received)) ||
			!["Available", "Inactive", "Expired", "Exhausted", "Used"].includes(status) ||
			amounts.length !== 2 || !Number.isSafeInteger(cents) || !Number.isSafeInteger(issuedCents) ||
			cents > issuedCents || (expiresAt !== null && !Number.isFinite(expiresAt))) {
			incomplete = true;
			continue;
		}
		const expiryDay = expiresAt === null ? "" : date.format(expiresAt);
		// Platform also labels spent grants Inactive. Keep only zero balances expiring this period.
		const spent = (status === "Inactive" || status === "Exhausted" || status === "Used") && !cents && expiryDay === benefitDay;
		if (!issuedCents || (status !== "Available" && !spent)) continue;
		if (expiresAt !== null && expiresAt <= now && expiryDay !== today) {
			if (cents > 0) incomplete = true; // "Available" contradicts the past expiry.
			continue;
		}
		const grant: Grant = { cents, issuedCents, expiresAt };
		if (expiresAt !== null) grant.dateOnly = true;
		grants.push(grant);
		if (expiryDay === benefitDay && (benefit.periodCents === undefined || issuedCents === benefit.periodCents))
			candidates.push(grant);
	}
	// An unverified row could be a second period candidate. Keep date-only
	// expiry rather than assigning the subscription's time to the wrong grant.
	if (!incomplete && candidates.length === 1) {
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

export async function saveCredits(account: string, benefit: ApiBenefit, snapshot: CreditSnapshot, verify?: () => Promise<void>) {
	await writePrivate(file(), JSON.stringify({ key: creditKey(account, benefit), manual: true, ...snapshot }), verify);
}
