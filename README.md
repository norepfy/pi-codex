<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/pi-codex.svg" width="96" height="96" alt="pi-codex"></a>
</p>

<h1 align="center">pi-codex</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

Track your ChatGPT (Codex) limits, banked resets, API credits, and upcoming announced resets right below [pi](https://pi.dev)'s editor—even when calling other providers.

```text
Codex │ 5h 2h30m ━━━━━━━━━━┃━━━━━━━ 12% │ Week 3d4h ━━━━━━━━━┃━━━━━━━ 59% │ 2 resets │ reset 12-20 02:00–08:00
```

## Install

```bash
pi install git:github.com/norepfy/pi-codex
```

This is the Git source used by `pibuff`. For npm, use `pi install npm:pi-buff-codex` (version 0.3.0 or later). **Choose npm or Git. Do not mix them across global and project installs.** Pi 1.10 and 1.12 treat mixed sources as separate packages in trusted projects, which can cause a missing `/codex` command and duplicate quota polling. Before switching, run `pi remove <old-source>` in its original scope.

Requires a ChatGPT login via **`openai-codex`**: run `/login` and choose **OpenAI Codex (legacy)**. Without it, the status line stays hidden.

> Newer pi versions recommend **OpenAI → Sign in with ChatGPT** for model calls, but its OAuth token is rejected by the quota and reset-credit endpoints used here. Keep `openai-codex` logged in for this extension; you can still call models through `openai` or any other provider.

## Commands

| Command | Action |
|---|---|
| `/codex` | Force-refresh limits, API benefit expiry, and linked balance (when enabled) |
| `/codex credits` | View balance, manage Chrome connection, cancel a check, or import a table |
| `/codex fast` | Choose Standard, Fast or Ultrafast. The menu starts on your saved speed (initially Standard). Changes persist and sync across sessions sharing the same Pi settings. |
| `/codex reset` | List banked resets (soonest to expire first) and redeem one |

**Before redeeming or changing speed:**
- **Local `/codex reset`** asks for confirmation with **Cancel as the default** because it spends the reset permanently. It restores quota immediately without delaying the original weekly reset time (`Week` countdown reflects this). `nothing_to_reset` means your quota is not limited and nothing was spent. Banked resets expire 30 days after grant.
- **Fast and Ultrafast** may consume more credits or increase API charges. Access depends on your plan or workspace. Changes apply to subsequent requests, not those already in progress. The animated label reads `Codex` for Fast and `Codex✦` for Ultrafast. On unsupported or unknown models it uses Standard without changing your preference. Switching back restores your saved speed.

## Read-only queries and integrations

Ask “How much Codex quota do I have left?” The read-only `codex_status` tool reads the current account's shared snapshot (normally up to one minute old). It reports percentages, not exact tokens. The windows, available cards, third-party forecasts and linked organization balance have separate sources and timestamps. Unknown is not zero. A query never enables Chrome access, changes speed or redeems a reset.

When Codemode is active at startup, only a short `codex` namespace is listed. Its tools are discoverable on demand without `tool_search`. Otherwise the tools register directly.

| Ask the model | Tool | Configured action (also works without a model) |
| --- | --- | --- |
| How much Codex quota or API credit is left? | `codex_status` · `quota` or `credits` | `codex.quota` / `codex.credits` |
| Is Fast on? | `codex_status` · `speed` | `codex.fast` shows status before selection |
| Enable Fast / turn Fast off | `codex_fast` · `Fast` / `Standard` | `codex.fast` |
| Use a reset card | `codex_reset` lists resets or spends one by `card` reference | `codex.reset` |

Standard and Fast set an explicit target without extra confirmation; repeated requests do not toggle. Ultrafast still requires human confirmation. The result distinguishes saved speed from the tier applied to requests for the current model. It does not verify provider billing. **`codex_reset({})` only lists cards. `codex_reset({card: reference})` immediately spends that card.** The model decides whether and how to ask first. The local `/codex reset` command still requires manual selection and confirmation, defaulting to Cancel. A managed model session needs a matching authorized action through its host, never the worker's local login. Chrome consent, connection management and table imports remain local setup, not exported actions.

Other local extensions can also read via the Pi event bus:

```ts
const offers = [];
pi.events.emit("pi:command:v1", { name: "codex.quota", offer: fn => offers.push(fn) });
if (offers.length === 1) console.log(await offers[0]({}));
```

`codex.fast` reads the host model with `flow.model()`. `codex.credits` returns the balance alone. Queries can be pinned with `account` (the 16-character fingerprint shown by local `/codex`). `codex.reset` requires the owner’s binding. A fixed interactive command can supply `select` and `confirm`. For programmatic use pass `input: "list"` or a specific reference. References identify an account, card and expiry, not permission. Recheck access with `check()` and honor cancellation.

The local menu remains available. Both paths recheck the chosen card and account and read limits and inventory again after submission. Private per-card attempt markers in `codex/redemptions/` prevent replay across restarts. A lost response or conflicting reading is not success. Check the account first; a card with an unresolved attempt stays blocked.

## API credits (optional)

Quota, resets, speed settings and manual `Import table` work on their own. For automatic checks, load one compatible reader such as an up-to-date [pi-browse](https://github.com/norepfy/pi-browse) in the same Pi session. Sign in to OpenAI Platform in Chrome, select the linked organization and choose `/codex credits` → `Connect Chrome`. This allows recurring read-only checks in an inactive tab for this login and organization. During a connection or balance check, reopen `/codex credits` and select `Cancel check` to cancel just that request. `Disconnect Chrome` revokes access across sessions. A connection request queued before you disconnected cannot restore access.

Pi Browse closes its temporary tab after each check unless it is no longer safe to do so. If you switch to the tab, it stays yours. The check can continue once in a new background tab without waiting for you to close yours.

Codex discovers a reader afresh via `pi.events` (`openai:platform-grants:v2`). Only a callback is broadcast. The linked organization and rendered table are exchanged privately; Codex verifies the organization and parses the USD amounts. With no reader or multiple readers, no browser request is made. Enable just one trusted reader and run `/reload`; installed files alone are not used.

A grant with an unknown state or an inconsistent amount or expiry is excluded, as is a grant expiring today without a known time. The subscription's exact expiry applies only to a unique matching grant. `≥$50` means at least $50 is verified; `Credit ?` means no positive amount could be verified. Neither is a confirmed zero.

Once Chrome confirms the current grant is spent and the organization has zero balance, the bar hides it and pauses automatic checks until a new benefit period (a Codex reset does not trigger a re-check). After a top-up, run `/codex` or `/codex credits` → `Check balance`.

Settings, imported credits, and snapshots live in `codex/` under the Pi agent directory. `credits-connection` holds a short account and organization fingerprint when connected, or a random revocation marker after disconnection. It never contains Chrome credentials.

<details>
<summary>Display rules, polling, and endpoints</summary>

### Display rules

- **Narrow terminals:** The title drops first, then labels and spacing shrink. For example: `5h 2h30m 12%│W 3d4h 59%│$96.58 13d7h│R×2`. `W` and `D` stand for weekly and daily limits, and `R×2` means two banked resets. Used percentages and the dollar balance take priority as space runs out.
- **Bars:** Show used quota (amber over 50%, red over 75%). On bars at least 6 cells wide, `┃` marks the elapsed fraction of the window (linear pace). It stays hidden at either end of the bar.
- **Banked resets:** Amber when any available reset expires within 14 days, red within 7 days (inclusive), and an animated four-color gradient within 24 hours.
- **Announced reset:** Shown in local time with the same gradient. If it won’t fit on the quota line, the forecast moves into the existing divider below. `reset` means a quota reset; `reset card` or `card` means a card grant. Very narrow views show just the date. Only upcoming announcements are shown—nothing is guessed from past intervals, and fetch failures silently keep the last value.
- **Source:** Announcements come anonymously from [AIHOT](https://aihot.news/codex-reset)'s public Codex reset calendar (no API key). Windows are predicted from the original post and past resets, not an official OpenAI schedule.

### Multi-session polling

Automatic checks run every 5 minutes and after each turn (at most once a minute). Sessions sharing a Pi directory and login use one locked snapshot in `codex/usage.json`. When it changes, even idle sessions update limits, resets, verified balance and announcements without calling the API or opening Chrome. Disconnecting Chrome hides the balance across sessions.

`/codex` forces a fresh check. Overlapping manual checks share the same result. Redeeming a reset always gets a separate follow-up check.

The AIHOT calendar is shared via `codex/aihot.json` and fetched at most once every 10 minutes with `If-None-Match` (`304` when unchanged). A `429` pauses polling for `Retry-After` (1 hour if missing); other errors back off for 10 minutes.

If refreshes stop, check `codex/usage.lock` and `codex/aihot.lock` in your Pi directory. Only directories are valid locks. If either is a regular file, close all Pi sessions sharing that directory and move the file to a backup before restarting. Leave lock directories alone.

### Endpoints

Reads the OAuth token from the **`openai-codex` entry** in `~/.pi/agent/auth.json` (or `$PI_CODING_AGENT_DIR/auth.json`), talks to `chatgpt.com`, and polls AIHOT anonymously:

| Endpoint | Purpose |
|---|---|
| `GET /backend-api/wham/usage` | Rate-limit windows |
| `GET /backend-api/product-account-links/accounts/{id}` and `/benefits/chatgpt_api_credits_promo` | Linked organization and API benefit expiry |
| `GET /backend-api/wham/rate-limit-reset-credits` | Banked resets |
| `POST /backend-api/wham/rate-limit-reset-credits/consume` | Redeem one reset |
| `GET https://aihot.news/api/v1/codex-resets/recent` | Next announced reset (no auth, gzip required, 10-min cadence, ETag) |

These are private ChatGPT endpoints; OpenAI can change them at any time.

</details>

Bar style follows [pi-sub-bar](https://github.com/marckrenn/pi-sub-bar). Not affiliated with OpenAI.

## License

MIT
