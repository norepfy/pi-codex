<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/pi-codex.svg" width="96" height="96" alt="pi-codex"></a>
</p>

<h1 align="center">pi-codex</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

在 [pi](https://pi.dev) 输入框下方查看 ChatGPT（Codex）额度、重置卡、API 余额和已公布的重置预告——切换到其他模型服务商时同样显示。

```text
Codex │ 5h 2h30m ━━━━━━━━━━┃━━━━━━━ 12% │ Week 3d4h ━━━━━━━━━┃━━━━━━━ 59% │ 2 resets │ reset 12-20 02:00–08:00
```

## 安装

```bash
pi install git:github.com/norepfy/pi-codex
```

以上是 `pibuff` 使用的 Git 来源。使用 npm 版（`pi install npm:pi-buff-codex`）请安装 0.3.0 或更新版本。**npm 和 Git 二选一，不要混装。全局和项目也要统一来源。** Pi 1.10 和 1.12 在受信任项目中会把混用的两种来源视为两个包，可能导致 `/codex` 命令不可用或额度重复轮询。切换前先在原安装范围执行 `pi remove <旧来源>`。

需要先通过 **`openai-codex`** 登录 ChatGPT：运行 `/login`，选择 **OpenAI Codex (legacy)**。未登录时额度栏保持隐藏。

> 新版 pi 推荐通过 **OpenAI → Sign in with ChatGPT** 调用模型，但其 OAuth token 会被本扩展使用的额度和重置卡查询接口拒绝。请保留 `openai-codex` 登录用于查询和兑换；模型调用仍可使用 `openai` 或任意其他 provider。

## 命令

| 命令 | 作用 |
|---|---|
| `/codex` | 强制刷新套餐额度、API 权益期限及关联组织余额（启用后） |
| `/codex credits` | 查看余额、管理 Chrome 连接或取消查询 |
| `/codex fast` | 直接切换 Standard、Fast 或 Ultrafast，无需二次确认。打开菜单默认选中当前实际生效档位（初始为 Standard），同一配置目录下的会话实时同步，重启后保留 |
| `/codex reset` | 列出可用重置卡（最快过期的在前）并兑换一张 |

**兑换或开启快速模式前请注意：**
- **本机 `/codex reset`** 选卡后会二次确认，**默认选项是取消**，因为兑换会永久消耗该卡。兑换后额度立即恢复，但不会推迟原来的周重置时间（`Week` 倒计时会如实反映）。返回 `nothing_to_reset` 表示当前额度未受限，不会消耗重置卡。重置卡在发放 30 天后过期。
- **Fast 和 Ultrafast** 均可直接切换，无需二次确认，可能消耗更多额度或产生更高 API 费用。不同渠道的支持模型与费率不同：
  - **OpenAI API（`openai` / `openai-responses`）：** Fast（原 Priority，2026-07-30 更名）约为 Standard 的 1.67×–2.5×（例如 `gpt-6.x` 为 2×、`gpt-5.5` 为 2.5×、`gpt-4.1` 为 1.75×、`gpt-4o` 为 1.70×、`gpt-4o-mini` 为 1.67×）。Ultrafast 支持 `gpt-6.2-astra`/`gpt-6.2-sol`（2027-02-28 太平洋时间前优惠价 3×，2027-03-01 起 6×）以及 `gpt-6-astra`/`gpt-6.1-sol`（6×）。
  - **Codex（`openai-codex` / `openai-codex-responses`）：** Fast 仅列出 GPT-6.x 模型（包含额度 2×–2.5×，购置额度/PAYG 2×；Business 活动价可能不同，不含旧款 GPT-5.x/GPT-4.x）。Ultrafast 支持 `gpt-6.2-astra`/`gpt-6.2-sol`（包含额度 6×，优惠 3× 或标准 6× 购置额度/PAYG）以及 `gpt-6-astra`/`gpt-6.1-sol`（包含额度 8×，购置额度/PAYG 6×）。
  - 实际可用性取决于渠道、套餐或工作区（例如 `gpt-6.3-astra` 仅支持 Fast 不支持 Ultrafast；Pro $200 的 Ultrafast 仅支持 Codex 中的 `gpt-6.2-sol`，Pro $500 及符合条件的 Enterprise/Edu 工作区支持 `gpt-6.2-astra` 和 `gpt-6.2-sol`）。本机无法核验账号权限或实际计费。切档只影响后续请求，不中断正在进行的请求。视觉上 Standard 保持普通 `Codex`，Fast 显示渐变色 `Codex`，Ultrafast 显示渐变色 `Codex✦`。模型不支持所选档位时，从偏好档位逐级向下选择最高可用档位（`Ultrafast → Fast → Standard`），明确提示回退（含启动或跨会话同步时，且不重复刷屏），不擅自升档，不改写偏好，切回支持的模型后自动恢复。打开 `/codex fast` 默认选中当前实际生效档位；回退期间首项为 `<生效档位> (fallback; keep <偏好档位>)`，直接回车或连续误按 Enter 不会改变偏好（包括并发更新时），而菜单中的纯 `<生效档位>` 选项支持显式将偏好保存为该回退档位。

## 只读查询与组合

直接问「现在 Codex 还剩多少 token？」即可。只读工具 `codex_status` 读取当前账号的共享快照（通常在一分钟内）。官方窗口只提供比例，不提供精确 token 数。额度、实际可用卡、第三方预告和关联组织余额分别标注来源和时间。未知不等于零。查询不新增 Chrome 授权、不切档、不兑换。

启动时已启用 Codemode，只列出简短的 `codex` 命名空间，按需发现工具，无需开启 `tool_search`。否则直接注册工具。

| 对模型说 | 模型工具 | 可配置动作（也可不经模型） |
| --- | --- | --- |
| 查额度或 API 余额 | `codex_status` · `quota` 或 `credits` | `codex.quota` / `codex.credits` |
| Fast 开着吗？ | `codex_status` · `speed` | `codex.fast` 选择前显示状态 |
| 开启 Fast / Ultrafast / 关闭加速 | `codex_fast` · `Standard` / `Fast` / `Ultrafast` | `codex.fast` |
| 帮我用一张重置卡 | `codex_reset` 列出可用卡或按 `card` 引用直接兑换 | `codex.reset` |

Standard、Fast、Ultrafast 三档均按目标直接设置，重复请求不反转，无需二次确认。结果区分已保存偏好和当前模型请求实际生效的档位（含 `Ultrafast → Fast → Standard` 回退），不保证上游计费结果或账号/工作区权限。**`codex_reset({})` 只列卡，`codex_reset({card: 引用})` 直接消耗指定卡。** 是否先询问、如何交互由模型决定。本机 `/codex reset` 仍须手动选卡、明确确认，默认取消。受管会话中的模型必须通过宿主已授权的对应动作调用，不能回退使用工作会话本机凭据。Chrome 授权和连接管理仍是本机设置，不对外提供。

其他本机扩展可通过 Pi 事件总线查询：

```ts
const offers = [];
pi.events.emit("pi:command:v1", { name: "codex.quota", offer: fn => offers.push(fn) });
if (offers.length === 1) console.log(await offers[0]({}));
```

`codex.fast` 用 `flow.model()` 读取宿主的当前模型。`codex.credits` 只返回余额。查询可传 `account`，限定本机 `/codex` 显示的 16 位账号指纹。`codex.reset` 要求本人绑定。显式交互命令可提供 `select` 与 `confirm`；程序调用传 `input: "list"` 或具体卡的引用。引用标识账号、卡和有效期，不代表权限。用 `check()` 复核权限并遵守取消信号。

本机菜单继续可用。两种入口都会复核账号和所选卡，提交后重新读取额度和余卡。私有的 `codex/redemptions/` 目录按卡记录尝试，避免重启后重复消费。丢失响应或核验结果矛盾不算成功，先查看账号，未查明结果的卡会保持锁定。

## API Credits（可选）

套餐额度、重置卡和速度设置均可独立使用。查余额需在同一 Pi 会话中启用一个兼容的读取扩展，例如最新版 [pi-browse](https://github.com/norepfy/pi-browse)。在 Chrome 登录 OpenAI Platform 并选中关联组织后，选择 `/codex credits` → `Connect Chrome`，即可授权在非活动标签页中定期只读查询当前账号与组织的余额。连接或手动查余额期间，再次打开 `/codex credits` 选择 `Cancel check`，只取消这次请求。选择 `Disconnect Chrome` 则在所有会话撤权，之前排队的连接请求也不会重新授权。

使用 Pi Browse 时，查完会关闭仍由它控制的临时页。如果你切到该页，Browse 会把它留给你，本次查询可另开一个后台页继续。你不用先关掉正在使用的页面。

Codex 每次查询前通过 `pi.events`（`openai:platform-grants:v2`）发现读取能力，事件只广播回调。关联组织和渲染后的表格通过私下调用传递，由 Codex 核对组织并解析美元金额。没有或有多个提供方时不会请求浏览器。请只启用一个可信读取扩展并执行 `/reload`；仅在磁盘上安装不会生效。

状态未知、金额或到期日无法核实、今天到期但缺少准确时间的赠额不计入可用余额。只有唯一匹配的赠额才采用订阅的准确到期时间。`≥$50` 表示已核实至少还有 50 美元，`Credit ?` 表示无法核实正余额，两者都不代表余额为零。

当 Chrome 确认本期赠送额度已用完且组织余额为零时，额度栏会隐藏余额并暂停自动查询，进入新权益周期后恢复（Codex 重置不会触发查余额）。充值后可运行 `/codex` 或 `/codex credits` → `Check balance` 立即查询。

设置和快照存放在 Pi agent 目录的 `codex/` 下。`credits-connection` 在连接时记录账号与组织的短摘要，断开后只保留一个随机撤权标记，不保存 Chrome 凭据。

<details>
<summary>显示规则、轮询与接口</summary>

### 显示规则

- **窄屏：** 空间不足时先省略标题，再缩写标签、收紧间距。例如 `5h 2h30m 12%│W 3d4h 59%│$96.58 13d7h│R×2`。`W` 和 `D` 分别表示周、日额度，`R×2` 表示还有两张重置卡。放不下全部信息时优先保留两档已用百分比和余额。
- **进度条：** 显示已用比例（超过 50% 变黄、超过 75% 变红）。宽度至少为 6 格时，`┃` 表示已过时间的比例。若参考线落在进度条两端，则不显示。
- **重置卡数量：** 任一可用卡将在 14 天内到期时变黄、7 天内变红（均含边界），24 小时内改用四色动态渐变。
- **重置预告：** 按本机时区显示，使用相同渐变色。主行放不下时，预告移到下方分隔线中间，不额外占行。额度重置标为 `reset`，发卡标为 `reset card` 或 `card`。极窄时只显示日期。仅显示尚未结束的预告，不根据历史间隔推测，获取失败时静默保留上次的值。
- **预告来源：** 匿名读取 [AIHOT](https://aihot.news/codex-reset) 的公开 Codex 重置日历（无需 API Key）。时间为 AIHOT 根据原帖和历史重置推算，并非 OpenAI 官方时间表。

### 多会话轮询

每 5 分钟及每轮对话结束后自动检查额度（最多每分钟一次）。同一配置目录、同一账号的会话通过带锁的 `codex/usage.json` 共享快照。快照更新后，空闲会话也会立即同步额度、重置卡、已核实的余额及预告，不额外请求 API 或查询 Chrome。断开 Chrome 后，各会话都会隐藏余额。

`/codex` 会强制刷新，重叠的手动刷新共享一次查询结果。兑换重置卡后会单独核验最新额度。

AIHOT 日历通过 `codex/aihot.json` 共享，最多每 10 分钟请求一次并携带 `If-None-Match`（未变化返回 `304`）。收到 `429` 按 `Retry-After` 暂停（无该头则 1 小时），其他失败退避 10 分钟。

若刷新停止，请检查 Pi 配置目录下的 `codex/usage.lock` 和 `codex/aihot.lock`。锁应为目录。若发现同名普通文件，请先关闭共享此配置目录的所有 Pi 会话，将该文件移至备份位置，再重启。不要改动锁目录。

### 接口

从 `~/.pi/agent/auth.json`（或 `$PI_CODING_AGENT_DIR/auth.json`）中的 **`openai-codex` 条目**读取 OAuth token，请求 `chatgpt.com`，并匿名读取 AIHOT 公开日历：

| 接口 | 用途 |
|---|---|
| `GET /backend-api/wham/usage` | 速率限制窗口 |
| `GET /backend-api/product-account-links/accounts/{id}` 及其 `/benefits/chatgpt_api_credits_promo` | 关联组织与 API 权益期限 |
| `GET /backend-api/wham/rate-limit-reset-credits` | 重置卡列表 |
| `POST /backend-api/wham/rate-limit-reset-credits/consume` | 兑换一张重置卡 |
| `GET https://aihot.news/api/v1/codex-resets/recent` | 下一次已公布的重置（无鉴权，须开 gzip，10 分钟一次，ETag） |

以上为 ChatGPT 私有接口，OpenAI 随时可能调整。

</details>

额度栏样式参考了 [pi-sub-bar](https://github.com/marckrenn/pi-sub-bar)。本项目与 OpenAI 无关。

## 许可证

MIT
