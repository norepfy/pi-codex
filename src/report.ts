import { creditTotals, formatDuration, windows, type QuotaView } from "./quota.ts";

const time = (ms?: number | null) => ms && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : "unknown";
const usd = (cents: number) => "$" + (cents / 100).toFixed(2);
const percent = (n: number) => Number(n.toFixed(3)) + "%";

export function creditReport(view: QuotaView, now = Date.now()) {
	const data = view.apiCredits;
	const title = "Linked organization · OpenAI API Credits (USD)";
	if (!data?.snapshot || data.stale || data.expiresAt <= now)
		return title + ": unknown (no current verified reading).";
	const source = data.verified ? "OpenAI Credit Grants" : "manually imported Credit Grants";
	const { total, uncertain, next, expiring } = creditTotals(data, now);
	const amount = uncertain ? "total unknown; verified minimum " + usd(total) : usd(total);
	const expiry = expiring ? "; next known expiry " + usd(expiring) + " at " + time(next) : "";
	return title + ": " + amount + expiry + "; benefit ends " + time(data.expiresAt)
		+ ". Source: " + source + " at " + time(data.snapshot.checkedAt) + ".";
}

export function quotaReport(view: QuotaView, label: string, now = Date.now()) {
	const lines = ["Codex #" + label + " · OpenAI /wham at " + time(view.checkedAt) + ". Plan percentages only, not API dollars. Exact token count unavailable."];
	for (const seconds of [18000, 604800]) {
		const name = seconds === 18000 ? "5h" : "Week";
		const w = !view.error && windows(view.usage).find(w => w.limit_window_seconds === seconds);
		const used = w && w.used_percent;
		if (!w || typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
			lines.push(name + ": unknown (" + (view.error ?? "window unavailable") + ").");
			continue;
		}
		const end = w.reset_at ? w.reset_at * 1000 : view.checkedAt && typeof w.reset_after_seconds === "number"
			? view.checkedAt + w.reset_after_seconds * 1000 : undefined;
		const elapsed = end !== undefined && end <= now;
		const balance = elapsed ? "unknown (reset time passed)" : percent(used) + " used, " + percent(100 - used)
			+ " left" + (used === 100 ? " (exhausted)" : "");
		lines.push(name + ": " + balance + "; reset " + time(end) + (end && end > now ? " in " + formatDuration(end - now) : ""));
	}
	const cards = view.cardExpiries?.filter(ms => ms === null || ms > now);
	lines.push("Available reset cards: " + (cards ? cards.length : "unknown (" + (view.cardError ?? "unavailable") + ")"));
	cards?.forEach((ms, i) => lines.push("  " + (i + 1) + ". expires " + time(ms)));
	const news = view.announcements?.filter(e => e.through >= now);
	lines.push("AIHOT forecasts (third-party, not granted; checked " + time(view.calendarAt) + "): "
		+ (news ? news.map(e => (e.kind === "card" ? "card grant" : "quota reset") + " " + time(e.from)
			+ (e.through !== e.from ? " to " + time(e.through) : "")).join("; ") || "none" : "unknown"));
	return lines.join("\n");
}
