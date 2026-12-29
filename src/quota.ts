/**
 * Quota line: the ChatGPT/Codex rate-limit windows in the style of pi-sub-bar, plus banked resets and the
 * post-redeem countdown. Pure rendering, so it can be tested without pi.
 */

import type { ApiCredits } from "./credits.ts";

export interface RateLimitWindow {
	used_percent?: number;
	limit_window_seconds?: number;
	reset_after_seconds?: number;
	reset_at?: number;
}

export interface UsageResponse {
	plan_type?: string;
	account_id?: string;
	rate_limit?: {
		primary_window?: RateLimitWindow | null;
		secondary_window?: RateLimitWindow | null;
	} | null;
}

/** Announced Codex reset from AIHOT's public calendar, already converted to epoch milliseconds. */
export interface ResetAnnouncement {
	/** Start of the announced window. */
	from: number;
	/** End of the announced window; equal to `from` for a single point in time. */
	through: number;
	/** Quota reset, or a reset-card grant. */
	kind: "reset" | "card";
}

export interface QuotaView {
	usage?: UsageResponse;
	checkedAt?: number;
	cardExpiries?: (number | null)[];
	cardError?: string;
	cardKeys?: string[];
	announcements?: ResetAnnouncement[];
	calendarAt?: number;
	apiCredits?: ApiCredits;
	/** Banked resets still available. */
	resets?: number;
	/** Earliest available reset expiry, in epoch milliseconds. */
	resetExpiresAt?: number;
	/** Next announced Codex quota reset from AIHOT's reset calendar. */
	nextReset?: ResetAnnouncement;
	error?: string;
}

/** Theme colors this line uses; matches pi's theme.fg names. */
export type Color = "text" | "muted" | "dim" | "warning" | "error" | "accent";
export interface Paint {
	fg(color: Color, text: string): string;
	bold(text: string): string;
	gradientTitle?: string;
	/** Optional moving-logo gradient for the announced reset; falls back to the accent color. */
	gradient?(text: string): string;
}

export const WARNING_AT_MS = 24 * 3600 * 1000;
export const URGENT_AT_MS = 2 * 3600 * 1000;
/** Within a day, the reset count is painted with the fast-mode gradient instead of a flat color. */
export const EMPHASIS_AT_MS = 24 * 3600 * 1000;
const MIN_BAR = 4;

export function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (days > 0) return `${days}d${hours > 0 ? `${hours}h` : ""}`;
	if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
	return `${minutes}m`;
}

/** pi-sub-bar's Codex labels: 5h, Day, Week. */
export function windowLabel(seconds?: number, brief = false): string {
	const hours = Math.round((seconds ?? 0) / 3600);
	if (hours >= 144) return brief ? "W" : "Week";
	if (hours >= 24) return brief ? "D" : "Day";
	return `${hours}h`;
}

/** Shortest window first, as in pi-sub-bar: 5h, then Week. */
export function windows(usage?: UsageResponse): RateLimitWindow[] {
	return [usage?.rate_limit?.primary_window, usage?.rate_limit?.secondary_window]
		.filter((window): window is RateLimitWindow => Boolean(window) && typeof window?.used_percent === "number")
		.sort((a, b) => (a.limit_window_seconds ?? 0) - (b.limit_window_seconds ?? 0));
}

/** Remaining-percent color, pi-sub-bar's base-warning-error scheme. */
export function remainingColor(remaining: number): Color {
	return remaining < 25 ? "error" : remaining < 50 ? "warning" : "muted";
}

/** Plain-text segments (no color codes), so widths can be measured before painting. */
interface Segment {
	plain: string;
	paint: (paint: Paint, barWidth: number) => string;
	bar?: number;
}

/** Try shorter labels before dropping fields. Keep the longest window and its countdown last. */
interface Detail {
	title?: boolean;
	bar?: boolean;
	times?: 1 | 2;
	resets?: boolean;
	api: "bar" | "balance" | "summary" | "compact" | "hidden";
	longestOnly?: boolean;
	brief?: boolean;
}

const timed = { times: 2, resets: true, api: "summary" } as const;
const full = { ...timed, bar: true };
const LEVELS: Detail[] = [
	{ ...full, title: true, api: "bar" },
	{ ...full, api: "bar" },
	{ ...full, api: "balance" },
	full,
	timed,
	{ ...timed, api: "compact" },
	{ times: 1, resets: true, api: "compact" },
	{ resets: true, api: "compact" },
	{ api: "compact" },
	{ resets: true, api: "hidden" },
	{ api: "hidden" },
	{ api: "hidden", longestOnly: true, times: 1 },
	{ api: "hidden", longestOnly: true },
];
const DETAILS = LEVELS.flatMap(level => level.title ? [level] : [level, { ...level, brief: true }]);

/** Elapsed fraction of a rate-limit window, clamped to [0, 1]. */
function elapsedRatio(window: RateLimitWindow, now: number): number | undefined {
	if (typeof window.limit_window_seconds !== "number" || window.limit_window_seconds <= 0) return undefined;
	if (typeof window.reset_at !== "number" || !Number.isFinite(window.reset_at)) return undefined;
	const total = window.limit_window_seconds * 1000;
	const remaining = window.reset_at * 1000 - now;
	return Math.max(0, Math.min(1, (total - remaining) / total));
}

/** Minimum bar width for showing the `┃` pace marker; narrower bars are too coarse. */
const MIN_PACE_BAR = 6;

/** Thin `pi-sub-bar` line bar (`━`) with an optional `┃` elapsed-time pace marker. */
function renderBar(paint: Paint, color: Color, used: number, barWidth: number, pace?: number): string {
	const filled = Math.round((used / 100) * barWidth);
	// Round like the fill, but only draw ┃ between two line cells.
	const position = Math.round((pace ?? 0) * barWidth);
	const marker = barWidth >= MIN_PACE_BAR && position > 0 && position < barWidth - 1 ? position : -1;
	let result = "";
	let runColor: Color | undefined;
	let runText = "";
	const flush = () => {
		if (!runText) return;
		result += runColor ? paint.fg(runColor, runText) : runText;
		runText = "";
	};
	for (let i = 0; i < barWidth; i++) {
		const isMarker = i === marker;
		const ch = isMarker ? "┃" : "━";
		const chColor: Color = isMarker ? "text" : i < filled ? color : "dim";
		if (chColor !== runColor) {
			flush();
			runColor = chColor;
		}
		runText += ch;
	}
	flush();
	return result;
}

/** Window segment: bold title, plain reset time, heavy line bar with elapsed-time pace marker, and used percent. */
function windowSegment(window: RateLimitWindow, now: number, detail: Detail, showTime: boolean): Segment {
	const label = windowLabel(window.limit_window_seconds, detail.brief);
	const reset = showTime && typeof window.reset_at === "number" ? formatDuration(window.reset_at * 1000 - now) : "";
	return progressSegment(label, reset, window.used_percent ?? 0, !!detail.bar, "", elapsedRatio(window, now));
}

function progressSegment(label: string, reset: string, percent: number, showBar: boolean, balance = "", pace?: number): Segment {
	const used = Math.max(0, Math.min(100, Math.round(percent)));
	const color = remainingColor(100 - used);
	const pct = `${used}%${balance ? " " + balance : ""}`;
	return {
		plain: `${label}${reset ? ` ${reset}` : ""}${showBar ? " " : ""} ${pct}`, // the bar sits before the percent
		bar: showBar ? used : undefined,
		paint: (paint, barWidth) => {
			const bar = showBar ? `${renderBar(paint, color, used, barWidth, pace)} ` : "";
			const head = paint.bold(paint.fg(color, label)) + (reset ? ` ${paint.fg(color, reset)}` : "");
			return `${head} ${bar}${paint.fg(color, pct)}`;
		},
	};
}

function textSegment(text: string, color: Color): Segment {
	return { plain: text, paint: (paint) => paint.fg(color, text) };
}

const two = (value: number) => String(value).padStart(2, "0");
const localDay = (ms: number) => { const date = new Date(ms); return `${two(date.getMonth() + 1)}-${two(date.getDate())}`; };
const localTime = (ms: number) => { const date = new Date(ms); return `${two(date.getHours())}:${two(date.getMinutes())}`; };

/** Whether any segment on the line uses the moving gradient at `now`, so the widget must animate. */
export function wantsGradient(view: QuotaView, now = Date.now()): boolean {
	if (view.nextReset && view.nextReset.through >= now) return true;
	return Boolean(view.resets) && (view.resetExpiresAt ?? Infinity) - now <= EMPHASIS_AT_MS;
}

/** Local-time reset window, e.g. "12-20 02:00–08:00" or "12-20 23:00–12-21 01:00". */
export function formatResetWindow(from: number, through: number): string {
	const start = `${localDay(from)} ${localTime(from)}`;
	if (through <= from) return start;
	const end = localDay(through) === localDay(from) ? localTime(through) : `${localDay(through)} ${localTime(through)}`;
	return `${start}–${end}`;
}

const usd = (cents: number) => "$" + (cents / 100).toFixed(2);
const shortUsd = (cents: number) => usd(cents).replace(/\.00$/, "");

/** Sum the same unexpired grants on both sides of the ratio. */
export function creditTotals(credits: ApiCredits, now: number) {
	const { snapshot, expiresAt } = credits;
	if (!snapshot) return { total: 0, issued: 0, next: expiresAt, expiring: 0 };
	// A date without a time gives a lower bound on that day, even for a
	// snapshot fetched before midnight. Do not present a partial sum as zero.
	const uncertain = snapshot.incomplete || snapshot.grants.some(g => g.dateOnly && g.cents > 0 && g.expiresAt !== null
		&& new Date(g.expiresAt).toDateString() === new Date(now).toDateString());
	const active = snapshot.grants.filter(g => g.expiresAt === null || g.expiresAt > now);
	const total = active.reduce((sum, g) => sum + g.cents, 0);
	const issued = active.reduce((sum, g) => sum + g.issuedCents, 0);
	// With nothing left at risk, count down the benefit period, not an unrelated spent grant.
	const next = total ? Math.min(...active.filter(g => g.cents > 0).map(g => g.expiresAt ?? Infinity)) : expiresAt;
	const expiring = active.reduce((sum, g) => sum + (g.expiresAt === next ? g.cents : 0), 0);
	return { total, issued, next, expiring, uncertain };
}

/** The timestamp belongs to the balance, not to the automatic refresh of the subscription. */
export function apiSegment(credits: ApiCredits, now: number, mode: "details" | "bar" | "balance" | "summary" | "brief" | "compact" = "details"): Segment {
	const { snapshot, expiresAt } = credits;
	if (expiresAt <= now) return textSegment("Credit expired", "error");
	if (credits.stale && mode !== "details") return textSegment("Credit ?", "warning");
	const { total, issued, next, expiring, uncertain } = creditTotals(credits, now);
	if (uncertain && snapshot) {
		if (mode !== "details") return textSegment(total ? "≥" + shortUsd(total) : "Credit ?", "warning");
		const known = total ? "≥" + usd(total) : "?";
		const time = localDay(snapshot.checkedAt) + " " + localTime(snapshot.checkedAt);
		const reason = snapshot.incomplete ? "some grants unverified" : "expiry time unknown";
		return textSegment(`API credits ${known} as of ${time} (${reason}${credits.stale ? "; stale" : ""})`, "warning");
	}
	const remaining = next - now;
	const color = remaining <= WARNING_AT_MS ? "error" : remaining <= 7 * 86_400_000 ? "warning" : "muted";
	const partial = Number.isFinite(next) && expiring < total;
	if (mode === "details") {
		const label = snapshot ? `API credits ${usd(total)} as of ${localDay(snapshot.checkedAt)} ${localTime(snapshot.checkedAt)}`
			: "API credits ?";
		if (credits.stale && snapshot) return textSegment(label + " (stale)", "warning");
		if (snapshot && !total) return textSegment(label, "dim");
		if (!Number.isFinite(next)) return textSegment(label, "muted");
		const time = next === expiresAt ? " " + localTime(next) : "";
		return textSegment(`${label}${partial ? " " + usd(expiring) : ""} exp ${localDay(next)}${time}`, color);
	}

	const label = snapshot ? shortUsd(total) : "Credit ?";
	const compact = textSegment(label, snapshot && !total ? "dim" : "muted");
	if (mode === "compact") return compact;
	// Only the subscription grant has an exact deadline; other grants have a date only.
	const when = !Number.isFinite(next) ? "" : next !== expiresAt ? localDay(next).replace("-", "/")
		: remaining < 60_000 ? "<1m" : formatDuration(remaining);
	const expiry = partial ? shortUsd(expiring) + (next === expiresAt ? " in " : " exp ") + when : when;
	if (issued && (mode === "bar" || mode === "balance")) {
		const balance = mode === "bar" ? `${label}/${shortUsd(issued)}` : label;
		return progressSegment("Credit", expiry, (issued - total) * 100 / issued, true, balance);
	}
	if (!expiry || (snapshot && !total)) return compact;
	const suffix = mode === "brief" && !partial ? expiry : `(${expiry})`;
	return {
		plain: `${label} ${suffix}`,
		paint: paint => paint.fg("muted", label) + " " + paint.fg(color, suffix),
	};
}

function isExhausted(credits: ApiCredits, now: number): boolean {
	const { total, uncertain } = creditTotals(credits, now);
	return Boolean(credits.snapshot && !credits.stale && credits.expiresAt > now && !uncertain && total === 0);
}

function segmentsFor(view: QuotaView, periods: RateLimitWindow[], detail: Detail, now: number, gradientTitle?: string): Segment[] {
	const segments: Segment[] = [];
	if (detail.title) {
		const title = gradientTitle ?? "Codex";
		segments.push({
			plain: title,
			paint: paint => paint.bold(gradientTitle && paint.gradient ? paint.gradient(title) : paint.fg("text", title)),
		});
	}
	if (view.error) segments.push(textSegment(view.error, "dim"));
	for (const [index, window] of periods.entries()) {
		const rank = periods.length - index;
		if (detail.longestOnly && rank > 1) continue;
		segments.push(windowSegment(window, now, detail, rank <= (detail.times ?? 0)));
	}
	if (view.apiCredits && detail.api !== "hidden") {
		segments.push(apiSegment(view.apiCredits, now, detail.brief && detail.api === "summary" ? "brief" : detail.api));
	}
	if (detail.resets && view.resets) {
		const remaining = (view.resetExpiresAt ?? Infinity) - now;
		const text = detail.brief ? `R×${view.resets}` : `${view.resets} reset${view.resets === 1 ? "" : "s"}`;
		if (remaining <= EMPHASIS_AT_MS) {
			segments.push({ plain: text, paint: (paint) => paint.gradient?.(text) ?? paint.fg("error", text) });
		} else {
			const color = remaining <= 7 * 86_400_000 ? "error" : remaining <= 14 * 86_400_000 ? "warning" : "muted";
			segments.push(textSegment(text, color));
		}
	}
	return segments;
}

/** Keep complete times when possible. On the narrowest rows, show dates, not a clipped timestamp. */
function announcement(event: ResetAnnouncement, now: number, width = Infinity) {
	const { kind, from, through } = event;
	const when = formatResetWindow(from, through);
	const full = `${kind === "reset" ? "reset" : "reset card"} ${when}`;
	if (full.length <= width) return full;
	const compact = `${kind} ${when}`;
	if (compact.length <= width) return compact;
	const hours = compact.replaceAll(":00", "h");
	if (hours.length <= width) return hours;
	const first = localDay(from);
	const last = localDay(through);
	const days = first === last ? first : `${first}–${last}`;
	const short = first.slice(0, 2) === last.slice(0, 2) ? `${first}–${last.slice(3)}` : days;
	const started = from <= now;
	const edge = started ? last : first;
	const hint = started ? "…" + edge : edge + "…";
	return [days, short, hint, edge].map(date => `${kind} ${date}`).find(text => text.length <= width);
}

const highlight = (paint: Paint, text: string) => paint.gradient?.(text) ?? paint.fg("accent", text);

/** The widget already owns a divider row. Use its center for a forecast that did not fit above. */
function divider(width: number, paint: Paint, now: number, event?: ResetAnnouncement) {
	const text = event && announcement(event, now, width);
	const rule = (length: number) => paint.fg("dim", "─".repeat(Math.max(0, length)));
	if (!text) return rule(width);
	const gap = width - text.length;
	const left = Math.floor(gap / 2);
	if (gap < 4) return " ".repeat(left) + highlight(paint, text) + " ".repeat(gap - left);
	return rule(left - 1) + " " + highlight(paint, text) + " " + rule(gap - left - 1);
}

/** Fit the quotas first. An announcement can share spare columns, never displace data. */
export function renderQuota(view: QuotaView, width: number, paint: Paint, now = Date.now()): string[] {
	const event = view.nextReset && view.nextReset.through >= now ? view.nextReset : undefined;
	const notice = event && announcement(event, now);
	const periods = windows(view.usage);
	if (view.apiCredits && isExhausted(view.apiCredits, now)) view = { ...view, apiCredits: undefined };
	const spaced = " │ ";
	const preferredBar = periods.some(period => elapsedRatio(period, now) !== undefined) ? MIN_PACE_BAR : MIN_BAR;
	for (const detail of DETAILS) {
		const segments = segmentsFor(view, periods, detail, now, paint.gradientTitle);
		const text = segments.reduce((sum, segment) => sum + [...segment.plain].length, 0);
		const bars = segments.filter(segment => segment.bar !== undefined).length;
		const gaps = Math.max(0, segments.length - 1);
		// Spend space on a useful pace marker before spelling out labels or padding separators.
		const roomy = width - text - gaps * spaced.length >= bars * preferredBar;
		if (!roomy && !detail.brief && !detail.title) continue;
		const separator = detail.brief && !roomy ? "│" : spaced;
		const available = width - text - gaps * separator.length;
		if (available < bars * MIN_BAR) continue;
		const inline = notice && separator.length + notice.length + bars * preferredBar <= available;
		const free = inline ? available - separator.length - notice.length : available;
		const barWidth = bars ? Math.floor(free / bars) : 0;
		const fields = segments.map(segment => segment.paint(paint, barWidth));
		if (inline) fields.push(highlight(paint, notice));
		return [fields.join(paint.fg("dim", separator)), divider(width, paint, now, inline ? undefined : event)];
	}
	const error = view.error && width > 1 ? paint.fg("dim", [...view.error].slice(0, width - 1).join("") + "…") : "";
	return [error, divider(width, paint, now, event)];
}
