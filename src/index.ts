/**
 * pi-codex
 *
 * Shows the ChatGPT/Codex quota of the account pi is logged into below the editor
 * (whatever model is selected), lists the banked rate-limit resets, lets you
 * redeem one, and shows the next announced reset from AIHOT's public calendar.
 *
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelTools } from "./tools.ts";
import { quotaReport, creditReport } from "./report.ts";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { browserWarning, connectCredits, creditConnection, creditIdentity, disconnectCredits, refreshCredits } from "./chrome.ts";
import { linkedBenefit, parseGrants, saveCredits, verifiedSpent } from "./credits.ts";
import { apiSegment, formatDuration, windows, type Paint, type QuotaView, renderQuota, type UsageResponse, wantsGradient } from "./quota.ts";
import { CALENDAR_MIN_INTERVAL_MS, type CalendarView, fetchCodexCalendar } from "./aihot.ts";
import { gradientText } from "./gradient.ts";
import { accountKey, agentDir, codexDir, sharedRefresh, watchFiles } from "./shared.ts";
import { serviceTier, speeds, speedSettings, type Speed } from "./speed.ts";

const BACKEND = "https://chatgpt.com/backend-api";
const WIDGET_KEY = "codex";
const REFRESH_MS = 5 * 60_000;
const AFTER_TURN_MIN_MS = 60_000;
// The periodic poll only fetches when no session has refreshed within (almost) a full period.
const TIMER_MIN_AGE_MS = REFRESH_MS - 5_000;
const REQUEST_TIMEOUT_MS = 20_000;
const USER_AGENT = "pi-codex";
const JWT_CLAIM_PATH = "https://api.openai.com/auth";

interface CodexAuth {
	access: string;
	accountId?: string;
	expires?: number;
}

const quotaKey = (auth: CodexAuth) => accountKey(`balance-v5\n${auth.accountId ?? ""}\n${auth.access}`);

/** HTTP rejection from the backend, kept structured so callers do not have to parse error text. */
class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

function accessAccountId(access: string): string | undefined {
	try {
		const payload = JSON.parse(Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8"));
		const accountId = payload?.[JWT_CLAIM_PATH]?.chatgpt_account_id;
		return typeof accountId === "string" && accountId ? accountId : undefined;
	} catch {
		return undefined;
	}
}

interface ResetCredit {
	id: string;
	reset_type: string;
	status: string;
	granted_at: string;
	expires_at?: string | null;
	title?: string | null;
	description?: string | null;
}

interface ResetCreditsResponse {
	credits: ResetCredit[];
	available_count?: number;
}

type ConsumeCode = "reset" | "nothing_to_reset" | "no_credit" | "already_redeemed";

interface ConsumeResponse {
	code: ConsumeCode;
	windows_reset?: number;
}

function authPath(): string {
	return join(agentDir(), "auth.json");
}

async function readAuth(): Promise<CodexAuth> {
	let raw: string;
	try {
		raw = await readFile(authPath(), "utf8");
	} catch {
		throw new Error("No pi credentials found. Log in to ChatGPT in pi first (/login).");
	}
	const auth = JSON.parse(raw)?.["openai-codex"] as CodexAuth | undefined;
	if (!auth?.access) {
		throw new Error("pi is not logged in to a ChatGPT (Codex) account. Run /login and pick ChatGPT.");
	}
	return auth;
}

/**
 * Prefer pi's resolved provider auth so an OAuth token near expiry is refreshed and persisted
 * under pi's credential lock. Fall back to the stored credential when the registry is unavailable
 * or a refresh fails; the backend's 401/403 remains the authoritative rejection.
 */
async function resolveAuth(registry: ExtensionContext["modelRegistry"]): Promise<CodexAuth> {
	const stored = await readAuth();
	try {
		const resolved = await registry?.getProviderAuth("openai-codex");
		const access = resolved?.auth?.apiKey;
		if (access) return { access, accountId: accessAccountId(access) ?? stored.accountId, expires: stored.expires };
	} catch {
		// Use the stored credential; the quota request will decide whether it is still accepted.
	}
	return stored;
}

async function api<T>(auth: CodexAuth, path: string, init?: RequestInit): Promise<T> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${auth.access}`,
		"User-Agent": USER_AGENT,
		...((init?.headers as Record<string, string> | undefined) ?? {}),
	};
	if (auth.accountId) headers["ChatGPT-Account-Id"] = auth.accountId;

	const response = await fetch(`${BACKEND}${path}`, {
		redirect: "error",
		...init,
		headers,
		signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});

	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			throw new HttpError(response.status, "ChatGPT session rejected (HTTP " + response.status + "). Re-login in pi with /login.");
		}
		// The backend may echo account details in error bodies.
		await response.body?.cancel().catch(() => {});
		throw new HttpError(response.status, `${init?.method ?? "GET"} ${path} failed: HTTP ${response.status}`);
	}
	return (await response.json()) as T;
}

async function availableResets(auth: CodexAuth, signal?: AbortSignal) {
	const result = await api<ResetCreditsResponse>(auth, "/wham/rate-limit-reset-credits", { signal });
	if (!Array.isArray(result?.credits)) throw new Error("Reset credits unavailable.");
	const now = Date.now();
	return result.credits.filter(credit => credit.status === "available" && expiryMs(credit) > now);
}

function expiryMs(credit: ResetCredit): number {
	const parsed = credit.expires_at ? Date.parse(credit.expires_at) : Number.NaN;
	// Credits without a usable expiry sort last; they are never the urgent one.
	return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

function formatLocal(ms: number): string {
	const date = new Date(ms);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Soonest expiry first. The backend already returns them that way, so only sort when it does not. */
function soonestFirst(credits: ResetCredit[]): ResetCredit[] {
	const alreadySorted = credits.every((credit, i) => i === 0 || expiryMs(credits[i - 1]) <= expiryMs(credit));
	return alreadySorted ? credits : [...credits].sort((a, b) => expiryMs(a) - expiryMs(b));
}

interface Interaction {
	signal: AbortSignal;
	account?: string;
	input?: string;
	committed?(): void;
	model?(): Promise<{ provider: string; id: string } | undefined>;
	check(): Promise<void>;
	select(title: string, options: string[]): Promise<number>;
	confirm(title: string, details: string): Promise<void>;
}
interface CommandRequest {
	name: string;
	offer(handler: (flow: Interaction) => Promise<string>, options: { model: true }): void;
}

function identity(auth: CodexAuth) {
	const claim = accessAccountId(auth.access);
	return claim && auth.accountId && claim !== auth.accountId ? undefined : auth.accountId || claim;
}

const loginExpired = "login expired — /login";
const unauthorizedLogin = "HTTP 401: " + loginExpired;
const accountChanged = "Account changed or unavailable. Cancelled without using a reset. Run /codex reset to select again.";
const uncertain = "Reset outcome unknown. The card may have been used. Check limits and remaining resets before redeeming another.";

export default function (pi: ExtensionAPI) {
	const lifetime = new AbortController();
	// Each replacement gets a fresh extension instance; pending requests can outlive this one.
	let closed = false;
	const settings = speedSettings();
	let speed: Speed = "Standard";
	pi.on("before_provider_request", ({ payload }, { model }) => {
		if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
		const id = "model" in payload && typeof payload.model === "string" ? payload.model : model?.id;
		const tier = serviceTier(speed, model, id);
		if (tier) return { ...payload, service_tier: tier };
	});

	let view: QuotaView = {};
	let refreshTimer: ReturnType<typeof setInterval> | undefined;
	let hasLogin = false;
	let refreshing: Promise<void> | undefined;
	let manualRefresh: AbortSignal | undefined;
	let reading: { stop: AbortController; current: () => Promise<boolean> } | undefined;
	// The registry can renew a token before the on-disk credential changes.
	let source: { login: string; key: string; revision?: string } | undefined;
	let generation = 0;
	let unwatch: (() => void) | undefined;
	type Check = { controller: AbortController; revision: string };
	let connecting: Check | undefined;
	// Shared by every pi session, so many open sessions cost no more requests than one.
	const shared = sharedRefresh<QuotaView>("usage");
	// AIHOT's reset calendar is account-independent and polled at most every 10 minutes.
	const resetCalendar = sharedRefresh<CalendarView>("aihot");

	const paint = (theme: ExtensionContext["ui"]["theme"], start = Date.now()): Paint => ({
		fg: (color, text) => theme.fg(color, text),
		bold: (text) => theme.bold(text),
		gradient: (text) => gradientText(text, Date.now() - start),
	});

	/** The plan line below the editor; hidden while pi is not logged in to ChatGPT. */
	const render = (ctx: ExtensionContext, show: boolean) => {
		if (closed || !ctx.hasUI) return;
		if (!show) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		ctx.ui.setWidget(WIDGET_KEY, (tui) => {
			const start = Date.now();
			const style = paint(ctx.ui.theme, start);
			const accelerated = serviceTier(speed, ctx.model);
			if (accelerated) style.gradientTitle = accelerated === "ultrafast" ? "Codex✦" : "Codex";
			// Any gradient on the line (fast title, announced reset, or a reset expiring within a day) ticks the bands.
			const redraw = () => {
				try {
					if (!closed && !disposed) tui.requestRender();
				} catch {
					dispose();
				}
			};
			const timer = accelerated || wantsGradient(view, start) ? setInterval(redraw, 50) : undefined;
			timer?.unref?.();
			// Keep idle countdowns current without fetching usage or duplicating the animation loop.
			let tick: ReturnType<typeof setTimeout> | undefined;
			// Never display a manual snapshot as an automatic reading.
			const visible = { ...view };
			if (!visible.apiCredits?.verified || visible.apiCredits.stale) visible.apiCredits = undefined;
			// Keep the widget compact; the full cause belongs in the query and reset reports.
			if (visible.error) visible.error = visible.error === unauthorizedLogin ? loginExpired : "unavailable";
			const credits = visible.apiCredits;
			const deadline = credits?.snapshot && !verifiedSpent(credits)
				? Math.min(credits.expiresAt, credits.snapshot.checkedAt + 6 * 60_000) : credits?.expiresAt;
			let disposed = false;
			const dispose = () => {
				disposed = true;
				clearInterval(timer);
				clearTimeout(tick);
			};
			const schedule = () => {
				if (closed || disposed || timer || !deadline) return;
				const remaining = deadline - Date.now();
				if (remaining <= 0) return;
				tick = setTimeout(() => {
					redraw();
					schedule();
				}, Math.min(remaining, remaining % 60_000 + 1));
				tick.unref?.();
			};
			schedule();
			return {
				render: (width: number) => {
					if (closed || disposed) return [];
					try {
						return renderQuota(deadline && deadline <= Date.now()
							? { ...visible, apiCredits: undefined } : visible, width, style);
					} catch {
						dispose();
						return [];
					}
				},
				invalidate: () => {},
				dispose,
			};
		}, { placement: "belowEditor" });
	};

	type Refresh = "turn" | "timer" | "manual" | "mutation" | "reset" | "connect";
	const fetchView = async (
		auth: CodexAuth,
		trigger: Refresh,
		previous: QuotaView = {},
		recheckAuth: () => Promise<CodexAuth>,
		check?: Check,
	) => {
		// The first attempt, one credential retry, benefit lookup and Chrome share one budget.
		const deadline = AbortSignal.timeout(24_000);
		const requests = () => {
			const signal = AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
			return [api<UsageResponse>(auth, "/wham/usage", { signal }), availableResets(auth, signal)] as const;
		};
		let [usage, credits, calendar] = await Promise.allSettled([
			...requests(),
			resetCalendar.refresh("codex-resets", CALENDAR_MIN_INTERVAL_MS, fetchCodexCalendar),
		]);
		const unauthorized = [usage, credits].some(r => r.status === "rejected" && r.reason instanceof HttpError && r.reason.status === 401);
		let renewedFrom: string | undefined;
		if (unauthorized && !deadline.aborted) {
			// Pi's credential refresh does not accept an AbortSignal.
			const latest = await Promise.race([recheckAuth(), once(deadline, "abort").then(() => undefined)])
				.catch(() => undefined);
			if (latest && latest.access !== auth.access) {
				if (auth.accountId && auth.accountId === latest.accountId) renewedFrom = quotaKey(auth);
				auth = latest;
				previous = {};
				[usage, credits] = await Promise.allSettled(requests());
			}
		}
		const checkedAt = Date.now();
		let apiCredits: QuotaView["apiCredits"];
		if (auth.accountId && usage.status === "fulfilled" && usage.value?.account_id === auth.accountId) {
			const signal = AbortSignal.any([deadline, AbortSignal.timeout(5_000)]);
			const benefit = await linkedBenefit(auth.accountId, path => api(auth, path, { redirect: "error", signal }))
				.catch(() => undefined);
			if (benefit) {
				const stop = new AbortController();
				const access = {
					events: pi.events,
					signal: AbortSignal.any([check?.controller.signal ?? lifetime.signal, stop.signal, deadline, AbortSignal.timeout(16_000)]),
					current: async () => {
						const login = await readAuth();
						const claim = accessAccountId(login.access);
						return (!claim || claim === auth.accountId) && (login.accountId ?? claim) === auth.accountId;
					},
				};
				// Connect under the same lock as normal refreshes. Publish this first reading directly.
				reading = { stop, current: access.current };
				try {
					apiCredits = trigger === "connect" && check && benefit.expiresAt > Date.now()
						? await connectCredits(access, auth.accountId, benefit, check.revision)
						: await refreshCredits(access, auth.accountId, benefit,
							trigger === "manual" || trigger === "mutation" ? undefined : previous.apiCredits);
				} finally {
					reading = undefined;
					if (check && connecting === check) connecting = undefined;
				}
			}
		}
		// An interrupted owner must not publish a snapshot for waiting sessions to join.
		check?.controller.signal.throwIfAborted();
		lifetime.signal.throwIfAborted();
		const available = credits.status === "fulfilled" ? credits.value : undefined;
		return { key: quotaKey(auth), renewedFrom, view: {
			apiCredits, checkedAt,
			cardKeys: available?.every(card => typeof card.id === "string" && card.id) ? available.map(card => accountKey(card.id)) : undefined,
			cardExpiries: available && soonestFirst(available).map(card => Number.isFinite(expiryMs(card)) ? expiryMs(card) : null),
			cardError: credits.status === "rejected" ? shortError(credits.reason) : undefined,
			announcements: calendar.status === "fulfilled" ? calendar.value.view?.announcements : previous.announcements,
			calendarAt: calendar.status === "fulfilled" ? calendar.value.view?.checkedAt : previous.calendarAt,
			usage: usage.status === "fulfilled" ? usage.value : previous.usage,
			resets: available?.length,
			resetExpiresAt: available?.length ? Math.min(...available.map(expiryMs)) : undefined,
			nextReset: calendar.status === "fulfilled" ? calendar.value.view?.next : previous.nextReset,
			error: usage.status === "rejected" ? shortError(usage.reason) : undefined,
		} };
	};

	const hide = (ctx: ExtensionContext) => {
		hasLogin = false;
		source = undefined;
		view = {};
		shared.forget();
		render(ctx, false);
	};

	const withoutDisconnectedBalance = (data: QuotaView, connected: string) => {
		const account = data.usage?.account_id;
		if (data.apiCredits?.verified && (!account || creditIdentity(account, data.apiCredits) !== connected)) {
			return { ...data, apiCredits: undefined };
		}
		return data;
	};

	// Passive readers never resolve OAuth, acquire a lock, write files, or refresh Chrome.
	// A local refresh or a newer event supersedes any in-flight reads.
	const followSnapshot = async (ctx: ExtensionContext) => {
		const ticket = ++generation;
		const [auth, { id: connected }] = await Promise.all([readAuth().catch(() => undefined), creditConnection()]);
		if (closed || ticket !== generation) return;
		if (!auth) return hide(ctx);
		const storedKey = quotaKey(auth);
		if (refreshing) {
			// Revocation must not wait for a slow backend. Defer only the new reading.
			if (source && storedKey !== source.login) hide(ctx);
			const visible = withoutDisconnectedBalance(view, connected);
			if (visible !== view) {
				view = visible;
				render(ctx, hasLogin);
			}
			await refreshing.catch(() => {});
			if (!closed && ticket === generation) await followSnapshot(ctx);
			return;
		}
		const key = storedKey === source?.login ? source.key : storedKey;
		const snapshot = await shared.read(key);
		if (closed || ticket !== generation) return;
		const account = snapshot?.view.usage?.account_id;
		if (account && auth.accountId && account !== auth.accountId) return hide(ctx);
		if (!snapshot && source?.login !== storedKey) return hide(ctx);
		const changed = snapshot && shared.accept(snapshot) && (!snapshot.revision || source?.revision !== snapshot.revision);
		const next = withoutDisconnectedBalance(changed ? snapshot.view : view, connected);
		if (next === view) return;
		if (changed) {
			source = { login: storedKey, key, revision: snapshot.revision };
			hasLogin = true;
		}
		view = next;
		render(ctx, hasLogin);
	};

	/**
	 * Show usage and banked resets; follows the login, never the selected model. Only queries the
	 * backend if no pi session has done so within `minAge`; otherwise the shared snapshot is shown.
	 */
	const refresh = async (
		ctx: ExtensionContext,
		trigger: Refresh = "turn",
		getAuth = () => resolveAuth(ctx.modelRegistry),
		check?: Check,
	) => {
		const minAge = trigger === "timer" ? TIMER_MIN_AGE_MS : trigger === "turn" ? AFTER_TURN_MIN_MS : 0;
		// Mutations must not reuse a refresh that began before the change.
		while (refreshing) {
			if (minAge) return refreshing;
			const owner = trigger === "manual" && manualRefresh;
			if (!owner) await refreshing.catch(() => {});
			else {
				try { return await refreshing; }
				catch (error) { if (!owner.aborted) throw error; }
			}
		}
		if (closed || check?.controller.signal.aborted) return;
		++generation;
		manualRefresh = trigger === "manual" ? check?.controller.signal ?? lifetime.signal : undefined;
		refreshing = (async () => {
			try {
				const stored = await readAuth().catch(() => undefined);
				if (closed) return;
				if (!stored) return hide(ctx);
				const auth = await getAuth().catch(() => undefined);
				if (closed) return;
				if (!auth) return hide(ctx);
				// Include the access token so a login refresh or re-login starts from a clean snapshot
				// instead of reusing a cached "login expired" error for the same account.
				const result = await shared.refresh(quotaKey(auth), minAge,
					previous => fetchView(auth, trigger, previous, getAuth, check),
					trigger === "manual");
				const [current, { id: connected }] = await Promise.all([readAuth().catch(() => undefined), creditConnection()]);
				if (closed) return;
				const reported = result.view?.usage?.account_id;
				if (!current || (quotaKey(current) !== quotaKey(stored) && quotaKey(current) !== result.key)
					|| (reported && auth.accountId && reported !== auth.accountId)) return hide(ctx);
				hasLogin = true;
				source = { login: quotaKey(current), key: result.key ?? quotaKey(auth), revision: result.revision };
				// A timed-out lock wait may return a cached view, not a manual reading.
				view = !minAge && !result.fetched && !result.joined ? { error: "unavailable" }
					: withoutDisconnectedBalance(result.view ?? {}, connected);
				render(ctx, true);
			} finally {
				refreshing = undefined;
			}
		})();
		return refreshing;
	};

	// Detached work has no Pi caller to handle a rejection. Retry on the next normal refresh.
	const background = (task: Promise<void> | undefined) => {
		void task?.catch(() => {});
	};

	const stopTimers = () => {
		if (refreshTimer) clearInterval(refreshTimer);
		refreshTimer = undefined;
	};

	// A chat may use a different model from the listener. Resolve it again before writing.
	const changeSpeed = async (ctx: ExtensionContext, input?: string, flow?: Interaction, signal?: AbortSignal): Promise<string> => {
		const live = AbortSignal.any([lifetime.signal, ...[flow?.signal, signal].filter((s): s is AbortSignal => !!s)]);
		const modelNow = async () => {
			if (!flow?.model) return ctx.model;
			const spec = await flow.model();
			if (!spec) return;
			return ctx.modelRegistry.find(spec.provider, spec.id);
		};
		const check = async () => {
			if (flow?.account) {
				const login = await readAuth().catch(() => undefined);
				const id = login && identity(login);
				if (!id || accountKey(id) !== flow.account) throw Error("Account changed.");
			}
			await flow?.check();
			live.throwIfAborted();
		};
		const describe = (saved: Speed, model: ExtensionContext["model"]) => {
			const current = serviceTier(saved, model) ? saved : "Standard";
			return `Codex speed · ${model ? model.provider + "/" + model.id : "no verified model"} · current: ${current}; saved: ${saved}. ` +
				"Applies to subsequent requests in all sessions sharing these settings. Unsupported models use Standard. " +
				"Fast and Ultrafast may cost more and require plan access.";
		};
		const model = await modelNow();
		await settings.reload();
		try { await check(); }
		catch { return "Account or permission changed. No changes made."; }
		const saved = settings.current();
		const status = saved ? describe(saved, model) : "Cannot verify saved Codex speed. Using Standard. Check settings.json.";
		if (input === "speed") return status;
		let choice = input;
		if (choice === undefined) {
			const options = [...speeds].filter(s => s !== saved)
				.map(s => s === "Standard" || serviceTier(s, model) ? s : `${s} (unavailable)`);
			options.unshift(!saved ? "Keep current settings" : saved === "Standard" || serviceTier(saved, model) ? saved : `${saved} (unavailable)`);
			choice = flow ? options[await flow.select(status, options)] : await ctx.ui.select(status, options, { signal: live });
			if (!choice || choice === options[0])
				return "No changes made. " + await changeSpeed(ctx, "speed", flow, signal);
		}
		if (!saved && choice !== "Standard") return status;
		const next = speeds.find(s => s === choice);
		if (!next || (next !== "Standard" && !serviceTier(next, model)))
			return "Requested speed unavailable. No changes made. " + status;
		if (next === "Ultrafast" && next !== saved) {
			const title = "Enable Ultrafast for all sessions sharing these settings?";
			if (flow) await flow.confirm(title, status);
			else if (!ctx.hasUI || await ctx.ui.select(title + " It may cost more.", ["Cancel", "Confirm"],
				{ signal: live, blockedKind: "permission" }) !== "Confirm")
				return "Ultrafast requires explicit confirmation. No changes made.";
		}
		try {
			if (next !== saved) {
				await settings.save(next, async () => {
					const current = await modelNow();
					if (next !== "Standard" && !serviceTier(next, current)) throw Error("Model changed.");
					await check();
				});
				flow?.committed?.();
			}
			const current = await modelNow();
			await settings.reload();
			const actual = settings.current();
			if (!actual) return "Cannot verify saved Codex speed. Check settings.json.";
			return (actual !== next ? "Saved speed differs from request. " : "") + describe(actual, current);
		} catch {
			return "Could not save or verify Codex speed. Check model support, permissions and current settings.";
		}
	};

	let unregister: (() => void) | undefined;

	const query = async (ctx: ExtensionContext, creditsOnly = false, binding?: string) => {
		const initial = await readAuth().catch(() => undefined);
		if (!initial) return "Not logged in to Codex. Run /login.";
		const account = identity(initial);
		if (!account || (binding && binding !== accountKey(account))) return "Codex account does not match or cannot be verified.";
		const auth = await resolveAuth(ctx.modelRegistry).catch(() => undefined);
		if (!auth || identity(auth) !== account) return "Codex account changed. Query cancelled.";
		try {
			await refresh(ctx, "turn", () => resolveAuth(ctx.modelRegistry));
			const [current, connection] = await Promise.all([readAuth(), creditConnection()]);
			if (closed || !hasLogin || identity(current) !== account || source?.login !== quotaKey(current)
				|| (source.key !== quotaKey(auth) && source.key !== quotaKey(current))
				|| (view.usage?.account_id && view.usage.account_id !== account))
				return "Codex account changed or could not be verified.";
			const data = withoutDisconnectedBalance(view, connection.id);
			const credits = creditReport(data);
			if (creditsOnly) return data.error ? "Codex limits unavailable: " + data.error + ". " + credits : credits;
			return credits + "\n" + quotaReport(data, accountKey(account).slice(0, 8));
		} catch {
			return "Codex query failed. Check your login and connection.";
		}
	};

	const reset = async (ctx: ExtensionContext, target: string | undefined, flow?: Interaction, toolSignal?: AbortSignal): Promise<string> => {
		const auth = await resolveAuth(ctx.modelRegistry).catch(() => undefined);
		if (!auth || closed) return "Not logged in to Codex. Run /login.";
		const account = identity(auth);
		if (flow && (!account || flow.account !== accountKey(account))) return "Owner account binding missing or incorrect. No reset used.";
		const matches = (other: CodexAuth) => account ? identity(other) === account
			: !other.accountId && !accessAccountId(other.access) && other.access === auth.access;
		const loggedIn = () => readAuth().then(matches, () => false);
		if (!matches(auth) || !await loggedIn()) return accountChanged;
		const label = accountKey(account || auth.access).slice(0, 8);
		const signal = AbortSignal.any([lifetime.signal, ...[flow?.signal, toolSignal].filter((s): s is AbortSignal => !!s)]);
		const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
		const list = async (login: CodexAuth) => soonestFirst(await availableResets(login, deadline()));
		let cards: ResetCredit[];
		try { cards = await list(auth); }
		catch (e) { return "Could not load reset credits: " + shortError(e); }
		if (!cards.length) return "No reset credits available on this ChatGPT account.";
		if (signal.aborted || !await loggedIn()) return accountChanged;
		const title = cards.length + " reset(s) available — soonest to expire first";
		const expires = (card: ResetCredit, local = false) => Number.isFinite(expiryMs(card))
			? "expires " + (local ? formatLocal(expiryMs(card)) : new Date(expiryMs(card)).toISOString())
				+ " (in " + formatDuration(expiryMs(card) - Date.now()) + ")" : "expiry unknown";
		// A reference identifies an exact account, card and expiry, not a position or a grant.
		const refs = cards.map(c => accountKey(JSON.stringify([account ?? auth.access, c.id, c.expires_at])));
		const valid = (card: ResetCredit) => typeof card.id === "string" && card.id
			&& cards.filter(c => c.id === card.id).length === 1 && (card.expires_at == null || Number.isFinite(expiryMs(card)));
		if (target === "list") return ["Account #" + label + ": " + title,
			...cards.map((c, i) => valid(c) ? "Reset #" + refs[i] + " — " + expires(c) : "Unverifiable card")].join("\n");

		let index: number;
		let menu: string[] = [];
		if (target === undefined) {
			const options = cards.map(card => (flow ? "Rate limit reset" : card.title?.trim() || "Rate limit reset") + " — " + expires(card, !flow));
			menu = options.map((option, i) => (i + 1) + ". " + option);
			index = flow ? await flow.select(title, options) : menu.indexOf(await ctx.ui.select(title, menu, { signal }) ?? "");
			if (!cards[index] || signal.aborted) return "";
		} else index = refs.indexOf(target);
		const chosen = cards[index];
		if (!chosen || !valid(chosen) || refs.indexOf(refs[index]) !== refs.lastIndexOf(refs[index]))
			return "Cannot verify that card. No reset used.";
		if (flow || target !== undefined) {
			await refresh(ctx, "manual");
			if (!account || signal.aborted || !await loggedIn() || view.error || view.usage?.account_id !== account
				|| !windows(view.usage).length || !view.cardKeys?.includes(accountKey(chosen.id))
				|| expiryMs(chosen) <= Date.now()) {
				const failure = lookupFailure(view) || "Account, quota or selected card unavailable.";
				return failure + " No reset used.";
			}
		}
		if (target === undefined) {
			const confirm = "Account #" + label + ": consume one card to reset Codex rate limits?";
			if (flow) await flow.confirm(confirm, "Selected #" + (index + 1) + " — " + expires(chosen) + "\n" + quotaReport(view, label));
			else if (await ctx.ui.select(confirm + " " + menu[index], ["Cancel", "Confirm"], { signal }) !== "Confirm")
				return "Cancelled. No reset was used.";
		}

		const current = await resolveAuth(ctx.modelRegistry).catch(() => undefined);
		if (signal.aborted || !current || !matches(current) || !await loggedIn()) return accountChanged;
		let latest: ResetCredit[];
		try { latest = await list(current); }
		catch (error) { return "Could not recheck selected reset card: " + shortError(error) + ". No reset used."; }
		const found = latest.filter(c => c.id === chosen.id);
		if (found.length !== 1 || found[0].expires_at !== chosen.expires_at)
			return "Selected card changed, expired or unavailable. No reset used.";

		// Reserve the exact card before dispatch, across sessions and restarts. A lost
		// response must never turn into a second POST with a new request ID.
		const dir = join(codexDir(), "redemptions");
		const marker = join(dir, accountKey(JSON.stringify([account ?? auth.access, chosen.id])));
		const id = randomUUID();
		try {
			await mkdir(dir, { recursive: true, mode: 0o700 });
			await writeFile(marker, id, { flag: "wx", mode: 0o600 });
		} catch {
			return "Cannot reserve this card or redemption already attempted. Check the result. Not retried.";
		}
		const release = () => unlink(marker).catch(() => {});
		try {
			const fresh = await resolveAuth(ctx.modelRegistry).catch(() => undefined);
			if (!fresh || !matches(fresh) || !await loggedIn()) { await release(); return accountChanged; }
			await flow?.check();
			if (signal.aborted || expiryMs(chosen) <= Date.now()) {
				await release();
				return accountChanged;
			}
		} catch { await release(); return "Cancelled. No reset was used."; }

		let result: ConsumeResponse | undefined;
		let postError: string | undefined;
		try {
			// After dispatch an interruption cannot guarantee cancellation.
			flow?.committed?.();
			result = await api<ConsumeResponse>(current, "/wham/rate-limit-reset-credits/consume", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ redeem_request_id: id, credit_id: chosen.id }),
			});
		} catch (error) {
			postError = shortError(error);
			if (error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408) {
				await release();
				const hint = error.status === 403 ? " Check your account access." : "";
				return "Redemption request rejected: " + postError + ". Card use not confirmed. Check remaining resets before proceeding." + hint;
			}
		}
		switch (result?.code) {
			case "nothing_to_reset": await release(); return "Nothing to reset — your quota is not limited right now.";
			case "no_credit": return "That reset is no longer available.";
			case "already_redeemed": return "That reset was already used.";
		}
		const unknown = result?.code === "reset" ? uncertain
			: uncertain + " Redemption POST: " + (postError ?? "invalid response") + ".";
		let sameAccount = false;
		try {
			await refresh(ctx, "reset", async () => {
				const latest = await resolveAuth(ctx.modelRegistry);
				sameAccount = matches(latest);
				return latest;
			});
		} catch (error) { return unknown + " Could not verify limits and remaining resets: " + shortError(error) + "."; }
		if (!hasLogin || !sameAccount || (view.usage?.account_id && view.usage.account_id !== account) || !await loggedIn())
			return "Could not verify the original account #" + label + ". " + unknown;
		const verified = !view.error && view.usage && windows(view.usage).length && view.cardKeys && !view.cardKeys.includes(accountKey(chosen.id))
			&& ((!flow && target === undefined) || view.usage.account_id === account);
		let message = result?.code === "reset" && verified ? "Reset applied." : unknown;
		if (!verified) {
			message += "\nCould not verify limits and remaining resets.";
			if (!view.error && !view.cardError) message += view.cardKeys?.includes(accountKey(chosen.id))
				? " Selected card still listed." : " Incomplete account, quota or card data.";
		}
		return message + "\n" + quotaReport(view, label);
	};

	const register = modelTools(pi, (name, input, ctx, signal) => {
		if (name === "codex.reset") return reset(ctx, input, undefined, signal);
		if (name === "codex.fast") return changeSpeed(ctx, input, undefined, signal);
		return query(ctx, name === "codex.credits");
	});

	pi.on("session_start", async (_event, ctx) => {
		register();
		unregister?.();
		unregister = pi.events.on("pi:command:v1", raw => {
			const request = raw as CommandRequest;
			if (request?.name === "codex.quota" || request?.name === "codex.credits") {
				request.offer(flow => query(ctx, request.name === "codex.credits", flow.account), { model: true });
			} else if (request?.name === "codex.fast") {
				request.offer(flow => changeSpeed(ctx, flow.input, flow), { model: true });
			} else if (request?.name === "codex.reset") {
				request.offer(flow => reset(ctx, flow.input, flow), { model: true });
			}
		});
		await settings.start(next => {
			if (closed || speed === next) return;
			speed = next;
			if (ctx.hasUI && hasLogin) render(ctx, true);
		});
		if (closed) return settings.close();
		unwatch?.();
		const follow = () => { if (ctx.hasUI) background(followSnapshot(ctx)); };
		// Do not wait on a refresh that is itself waiting on the browser.
		const stopFiles = watchFiles(codexDir(), {
			"settings.json": () => background(settings.reload()),
			"usage.json": follow,
			"credits-connection": () => { reading?.stop.abort(); follow(); },
		});
		const stopAuth = watchFiles(agentDir(), { "auth.json": () => {
			const active = reading;
			if (active) background(active.current().catch(() => false).then(ok => { if (!ok) active.stop.abort(); }));
			follow();
		} });
		unwatch = () => { stopFiles(); stopAuth(); };
		await settings.reload();
		if (closed || !ctx.hasUI) return;
		background(refresh(ctx));
		stopTimers();
		refreshTimer = setInterval(() => background(refresh(ctx, "timer")), REFRESH_MS);
		refreshTimer.unref?.();
	});

	pi.on("model_select", ({ model }, ctx) => {
		if (closed || !ctx.hasUI || speed === "Standard") return;
		render(ctx, hasLogin);
		if (!serviceTier(speed, model)) {
			ctx.ui.notify(`${speed} unavailable for ${model.id}. Using Standard; saved speed unchanged.`, "info");
		}
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (ctx.hasUI) background(refresh(ctx));
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		closed = true;
		unregister?.();
		lifetime.abort();
		unwatch?.();
		settings.close();
		connecting?.controller.abort();
		stopTimers();
		ctx.ui.setWidget(WIDGET_KEY, undefined);
	});

	pi.registerCommand("codex", {
		description: "Codex plan: refresh limits, import API credits, redeem a reset, or choose a speed",
		getArgumentCompletions: (prefix: string) => {
			const items = [
				{ value: "credits", label: "credits", description: "Manage API credits" },
				{ value: "fast", label: "fast", description: "Choose Standard, Fast or Ultrafast" },
				{ value: "reset", label: "reset", description: "List banked resets and redeem one" },
			].filter((item) => item.value.startsWith(prefix));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const notify = (...args: Parameters<typeof ctx.ui.notify>) => {
				if (!closed) ctx.ui.notify(...args);
			};
			const command = args.trim().toLowerCase();

			if (command === "fast") {
				if (!ctx.hasUI) {
					notify("Choosing a Codex speed needs an interactive session.", "error");
					return;
				}
				notify(await changeSpeed(ctx), "info");
				return;
			}

			let action: string | undefined;
			let revision = "";
			if (command === "credits") {
				if (!ctx.hasUI) return;
				const title = view.apiCredits?.snapshot
					? apiSegment(view.apiCredits, Date.now()).plain : "API credits";
				if (connecting) {
					const check = connecting;
					if (await ctx.ui.select(title, ["Keep checking", "Cancel check"]) === "Cancel check" && connecting === check) {
						check.controller.abort();
						notify("Cancelled Platform check.", "info");
					}
					return;
				}
				const connection = await creditConnection();
				if (closed) return;
				revision = connection.revision;
				action = connection.id
					? await ctx.ui.select(title, ["Check balance", "Disconnect Chrome"])
					: await ctx.ui.select(title + " · Connect: recurring read-only checks of the linked org in a background tab",
						["Cancel", "Connect Chrome", "Import table"]);
				if (closed || !action || action === "Cancel") return;
			} else if (command && command !== "reset") {
				notify("Use /codex credits, /codex fast or /codex reset.", "info");
				return;
			}

			const refreshLimits = async (check?: Check, trigger: Refresh = "manual") => {
				await refresh(ctx, trigger, undefined, check);
				if (closed || check?.controller.signal.aborted) return false;
				if (!hasLogin) {
					notify("pi is not logged in to a ChatGPT (Codex) account. Run /login and pick ChatGPT.", "error");
					return false;
				}
				if (view.error || !view.usage) {
					notify(lookupFailure(view) || "Codex limits unavailable.", "warning");
					return false;
				}
				return true;
			};

			if (action === "Check balance" || action === "Connect Chrome") {
				if (connecting) return;
				const check = connecting = { controller: new AbortController(), revision };
				const { signal } = check.controller;
				const login = action !== "Check balance";
				notify(login ? "Checking Platform in an inactive Chrome tab." :
					"Checking Platform in the background. You can continue chatting.", "info");
				background((async () => {
					if (!await refreshLimits(check, login ? "connect" : "manual")) return;
					const account = view.usage?.account_id;
					const benefit = view.apiCredits;
					if (!account || !benefit || benefit.expiresAt <= Date.now()) {
						notify("No verified linked API benefit in this session.", "warning");
						return;
					}
					if (benefit.verified && benefit.snapshot) {
						notify(apiSegment(benefit, Date.now()).plain, "info");
					} else notify("Could not verify Platform. Check that one grants reader is enabled, then verify sign-in and organization.", "warning");
				})().catch(error => {
					if (!signal.aborted) notify(browserWarning(error), "warning");
				}).finally(() => { if (connecting === check) connecting = undefined; }));
				return;
			}

			if (action === "Disconnect Chrome") {
				connecting?.controller.abort();
				try {
					await disconnectCredits();
					await refresh(ctx, "mutation");
					notify("Platform balance disconnected.", "info");
				} catch (error) {
					notify(error instanceof Error ? error.message : "Disconnect failed.", "warning");
				}
				return;
			}

			if (command !== "reset") {
				const chrome = !command && (await creditConnection()).id;
				const report = () => {
					const balance = view.apiCredits && (view.apiCredits.verified || action === "Import table")
						? " " + apiSegment(view.apiCredits, Date.now()).plain : chrome ? " API balance unavailable." : "";
					if (view.resets === undefined) {
						notify((lookupFailure(view) || "Banked reset count unavailable.") + balance, "warning");
					} else {
						notify(`Codex${view.usage?.plan_type ? " " + view.usage.plan_type : ""} limits refreshed; ${view.resets} banked reset(s).${balance}${view.usage?.account_id ? " Account #" + accountKey(view.usage.account_id) : ""}`, "info");
					}
				};
				if (chrome) {
					background(refreshLimits().then(ok => { if (ok) report(); })
						.catch(() => notify("Could not refresh Codex limits.", "warning")));
					return;
				}
				if (!await refreshLimits()) return;
				if (action === "Import table") {
					const account = view.usage?.account_id;
					const benefit = view.apiCredits;
					if (!ctx.hasUI || !account || !benefit || benefit.expiresAt <= Date.now()) {
						notify("No verified linked API benefit in this session.", "warning");
						return;
					}
					const url = "https://platform.openai.com/settings/organization/billing/credit-grants?with_org=" + benefit.org;
					notify(url, "info");
					const input = await ctx.ui.editor("Paste the linked organization's USD Credit Grants table with column headers (not an API key)");
					if (closed || !input?.trim()) return;
					const snapshot = parseGrants(input, benefit, Date.now());
					if (!snapshot) {
						notify("Could not verify the USD Credit Grants table. Copy the column headers and all grant rows.", "warning");
						return;
					}
					try {
						await saveCredits(account, benefit, snapshot, async () => {
							const login = await readAuth();
							const claim = accessAccountId(login.access);
							if (closed || benefit.expiresAt <= Date.now() || (claim && claim !== account)
								|| (login.accountId ?? claim) !== account) throw Error("The login or benefit changed.");
						});
					} catch {
						notify("Could not save the API credit snapshot.", "error");
						return;
					}
					if (!await refreshLimits(undefined, "mutation")) return;
				}
				report();
				return;
			}

			if (!ctx.hasUI) {
				notify("/codex reset needs an interactive session.", "error");
				return;
			}

			const message = await reset(ctx, undefined);
			if (message) notify(message, message.startsWith("Reset applied.") ? "info" : "warning");
		},
	});
}

function lookupFailure(view: QuotaView): string {
	return [
		view.error && (view.error === "unavailable" ? "Codex limits unavailable." : "Codex limits unavailable: " + view.error + "."),
		view.cardError && "Banked reset count unavailable: " + view.cardError + ".",
	].filter(Boolean).join(" ");
}

function shortError(reason: unknown): string {
	if (reason instanceof HttpError && Number.isInteger(reason.status) && reason.status >= 100 && reason.status <= 599)
		return reason.status === 401 ? unauthorizedLogin : "HTTP " + reason.status;
	if (reason instanceof SyntaxError) return "invalid JSON";
	if (reason instanceof Error && reason.name === "TimeoutError") return "request timed out";
	if (reason instanceof Error && reason.name === "AbortError") return "request aborted";
	return "request failed";
}
