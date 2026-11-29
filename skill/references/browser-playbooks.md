# 浏览器自动化操作手册

本手册覆盖无法纯靠 CLI 完成的网页侧步骤。执行浏览器操作时遵守两条铁律：
1. **优先复用用户已登录的浏览器上下文**（如 `ego-browser`），减少登录摩擦。
2. **遇登录、2FA、人机验证（CAPTCHA / Turnstile）、绑卡验证时立刻暂停请用户接管**，严禁尝试绕过。

---

## Stage 1：GCP 赠金与结算账号

### 路径 A：Google AI Pro / Google Developer Program 每月 $10 赠金（推荐）

1. 打开 Google Developer Program 权益页：`https://developers.google.com/program/my-benefits`（或从 Google AI Pro / Google One 权益入口跳转）。
2. 若未登录，请用户完成 Google 账号登录。
3. 在权益卡片中找到 **Google Cloud monthly credit ($10/month)**（通常随 Google AI Pro 赠送，有效期 12 个月）：
   - 若显示「Claim / Redeem / 领取」，点击领取并按引导绑定到目标 GCP 结算账号。
   - 若显示已领取，记录对应结算账号名与有效期。
4. 打开 GCP 结算页验证到账：`https://console.cloud.google.com/billing`
   - 进入目标 Billing Account → **Credits（赠金）** 或 **Overview**，确认能看到 `$10/月` 赠金条目且结算账号状态为 `Active`。
   - 从 URL 或页面详情中提取 `BILLING_ACCOUNT`（格式类似 `XXXXXX-XXXXXX-XXXXXX`）。

### 路径 B：新号 $300 试用金（替代方案）

1. 打开 `https://console.cloud.google.com/freetrial`。
2. 请用户完成身份/信用卡验证并激活免费试用，之后同样到 `https://console.cloud.google.com/billing` 提取 `BILLING_ACCOUNT`。

### 必做护栏：创建双预算告警

在 `https://console.cloud.google.com/billing` → 左侧 **Budgets & alerts（预算和提醒）** → **Create budget**：

1. **毛支出告警（不含赠金）**：
   - 名称：`gcp-proxy monthly (gross)`
   - 范围：选中本项目（或整个结算账号）
   - 金额：按结算币种设约等值 `$10.5–11`（例如 USD `11` 或 SGD `14`）
   - **取消勾选**「Discounts / Credits（扣除赠金）」以监控原始消耗
   - 阈值：`50%`、`80%`、`100%`，勾选邮件通知
2. **净支出告警（含赠金后实际自费）**：
   - 名称：`gcp-proxy monthly (net alert)`
   - 金额：约等值 `$1.5–2`（例如 USD `2` 或 SGD `2`）
   - **勾选**扣除赠金（Credits）
   - 阈值：`50%`、`100%`，勾选邮件通知

---

## Stage 2：GCP Console 辅助检查（仅在 CLI 无法直接操作时使用）

通常 Stage 2 全部用 `gcloud` CLI 完成。若用户是首次开通 GCP，可能需要到网页点一次服务条款：
- 打开 `https://console.cloud.google.com/projectcreate` 确认已同意 GCP Terms of Service。
- 若 `gcloud billing projects link` 提示权限不足，打开 `https://console.cloud.google.com/billing/linkedaccount?project=<GCP_PROJECT>` 手动点「Link a billing account」。

---

## Stage 3：DuckDNS Token 与三条子域

1. 打开 `https://www.duckdns.org/`。
2. 如未登录，请用户通过页面顶部 OAuth（Google / GitHub / Persona 等）登录并完成可能出现的人机验证。
3. 登录成功后，在页面信息区读取：
   - **`token`**：36 位 UUID 格式字符串 → 记录为 `DDNS_TOKEN`。
   - **已用域名数**：DuckDNS 免费账号最多 5 条子域，确认至少还有 3 个空位（不够则请用户清理闲置子域或换账号）。
4. 生成一个不易撞车的短前缀 `<prefix>`（仅小写字母、数字、连字符，建议 6–12 位，例如 `gp-` + 4 位随机小写字母数字）。
5. 在 `sub domain` 输入框中依次添加 3 条域名：
   - `<prefix>-tw` → 点击 `add domain`
   - `<prefix>-jp` → 点击 `add domain`
   - `<prefix>-sg` → 点击 `add domain`
6. 若任意一条提示已被占用，直接更换 `<prefix>` 并删掉已建的同前缀残余域名，保持三区前缀统一。
7. 无需手动填写 IP（后续由 Cloudflare Worker Cron 根据 GCP 实际公网 IP 自动维护）。

> 注意：DuckDNS 的 `token` 为账号级且**无法重置**。切勿截图公开或写入仓库文件。

---

## Stage 4：Cloudflare 与 Zero Trust 面板域名

1. 优先用 CLI 完成登录（会在浏览器打开 OAuth 授权页，请用户点击 **Allow**）：
   - `npx --yes wrangler@4 login`（Workers / KV 部署）
   - `cf auth login`（Cloudflare Zero Trust Access 管理）
2. 核对 Zero Trust 组织是否已初始化：
   - 先用 CLI 检查：`CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID" cf zero-trust organizations list -q`。
   - 若账号从未开通过 Cloudflare One / Zero Trust（返回空或报错），打开 `https://one.dash.cloudflare.com/` 由用户选择免费的 **Zero Trust Free** 计划并设定团队名称（`<team>.cloudflareaccess.com`），完成后即可全程回到 `cf zero-trust` CLI 操作。
3. 如需在网页核对 Account ID 或自定义域名：
   - 打开 `https://dash.cloudflare.com/`，进入主页即可从 URL（`https://dash.cloudflare.com/<32位AccountID>/...`）或右侧栏拿到 `CF_ACCOUNT_ID`。
   - **使用自定义域名时**：确认目标根域（例如 `example.com`）已托管在当前 Cloudflare 账号且状态为 `Active`（DNS 由 Cloudflare 接管）。选定子域如 `gcp.example.com` 填入 `PANEL_HOST`，**无需提前手动建 DNS 记录**（`wrangler deploy` 会通过 `custom_domain = true` 自动签证书并建路由）。
   - **无自定义域名时**：确认该账号的 Workers 子域（`*.workers.dev`）已启用（首次在 `Workers & Pages` 页点一次初始化即可），`PANEL_HOST` 留空。
