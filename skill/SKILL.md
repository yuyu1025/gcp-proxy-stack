---
name: gcp-proxy-stack-deploy
description: >-
  End-to-end deployment skill for gcp-proxy-stack (GCP 3-region sing-box VLESS+Vision+REALITY +
  Cloudflare Worker control plane + DuckDNS). Use when the user asks to deploy, bootstrap, resume,
  or verify a low-cost GCP proxy subscription from scratch—combining browser automation (claiming
  Google AI Pro / Developer Program GCP credits, enabling GCP billing & budget alerts, registering
  DuckDNS token/subdomains, checking Cloudflare) with CLI tooling (gcloud, wrangler, setup.sh, curl).
---

# gcp-proxy-stack 全链路部署 Skill

本 Skill 指导 Agent 以「**浏览器自动化 + CLI 编排 + 状态账本断点续跑**」的方式，从零把 `gcp-proxy-stack` 部署到用户自己的 GCP、DuckDNS 与 Cloudflare 账号，并交付可直接导入客户端的固定订阅地址与控制台面板。

- **方案背景**：受 [@0xtutututu 推文](https://x.com/0xtutututu/status/2126004895795007807) 启发，利用 Google Developer Program / Google AI Pro 每月 `$10` GCP 赠金（或新号 `$300` 试用金），部署台湾 / 东京 / 新加坡三台轻量实例（**单台开机 + 两台冷备**、Standard 网络层、DuckDNS 动态 IP），并用 Cloudflare Worker 承接订阅下发、滚动切区、流量监控与加密密钥库。
- **配套脚本与参考手册**（按需读取，避免浪费上下文）：
  - 状态账本：[scripts/state.sh](./scripts/state.sh)
  - 浏览器操作细则：[references/browser-playbooks.md](./references/browser-playbooks.md)
  - CLI 部署、无域回填、三节点预热与验收手册：[references/deploy-and-verify.md](./references/deploy-and-verify.md)

---

## 硬性约束（执行前必读）

1. **先读账本，再干活**：每次启动先运行 `skill/scripts/state.sh stages` 和 `skill/scripts/state.sh show`。已标记 `done` 的阶段默认跳过，禁止盲目重建资源。
2. **人工接管边界（绝对不可越界）**：
   - 遇到**账号登录、2FA、人机验证（CAPTCHA / Turnstile / reCAPTCHA）、绑定信用卡/结算验证**时，立即暂停并请用户在浏览器中手动完成，严禁尝试绕过验证码或猜测凭据。
   - 涉及**删除已有防火墙规则或已有云资源**（如 `default-allow-ssh`）前，若该项目非本次新建，先向用户确认无其他业务依赖再执行。
3. **密钥与仓库红线**：
   - 所有真实凭据只落盘到本机 `600` 权限文件（`~/.gcp-proxy-stack/state.env`、`deploy.env`、`node/config.sh`、`worker/wrangler.toml`），**严禁写入任何 Git 跟踪文件**。
   - 不要在终端输出里整段回显 `MASTER_KEY` / `GCP_SA_KEY`；查看账本默认用 `state.sh show`（自动打码），仅最终向用户交付时按需取出。
4. **机型与成本共识**：
   - `setup.sh` 默认机型为 **`f1-micro`**（贴合 `$10/月` 赠金，自费约 `$0–1/月`）；若用户更看重内存与性能可改为 `e2-micro`。
   - 开始前一次性向用户确认 4 个决策项，避免中途反复打断：
     1. 机型：`f1-micro`（推荐，贴合 `$10` 赠金）还是 `e2-micro`
     2. 面板域名：有 Cloudflare 托管的自定义域（如 `gcp.example.com`）还是直接用免费 `*.workers.dev`
     3. 默认主用地区：`tw`（台湾，默认）/ `jp`（东京）/ `sg`（新加坡）
     4. 本地浏览器工具是否已登录 Google / DuckDNS / Cloudflare（优先使用用户已登录的浏览器环境，例如 `ego-browser`）

---

## 第 0 步：环境预检与断点恢复

在仓库根目录执行：

```bash
# 1. 检查本地必需工具
for c in gcloud node npx python3 curl openssl dig; do
  command -v "$c" >/dev/null && echo "ok  $c" || echo "MISS $c"
done

# 2. 初始化或查看账本
./skill/scripts/state.sh init
./skill/scripts/state.sh stages
./skill/scripts/state.sh show
```

- 若仓库根目录已存在 `deploy.env` 或 `node/config.sh`，先导入：`./skill/scripts/state.sh import .`
- 若缺少 `gcloud` / `node` / `python3`，先指导用户安装后再继续。

---

## 六阶段全链路流程

每个阶段严格遵守：**前置检查 → 执行动作 → 写入账本（`state.sh set ...`）→ 过关门禁**。

### Stage 1：赠金申领与结算账号（`STAGE_CREDIT`）

- **工具**：浏览器自动化（详细页面路径与核对点见 [references/browser-playbooks.md](./references/browser-playbooks.md#stage-1-gcp-赠金与结算账号)）
- **目标**：
  1. 确认或申领 GCP 赠金：优先 Google AI Pro / Google Developer Program 每月 `$10` 赠金（12 个月），或确认已有 `$300` 试用金 / 可用结算账号。
  2. 确认至少有一个状态为 `Active` 的 Billing Account，记录 `BILLING_ACCOUNT` ID。
  3. 强烈建议顺手在 GCP Billing 页面创建两条预算告警（毛支出约 `$10–11`、净支出约 `$1–2`），防超额流量或忘关机。
- **记账**：
  ```bash
  ./skill/scripts/state.sh set \
    GCP_ACCOUNT="<google-email>" \
    BILLING_ACCOUNT="<billing-account-id>" \
    CREDIT_MONTHLY="<如 10USD 或 none>" \
    TRIAL_CREDIT="<如 300USD 或 none>" \
    STAGE_CREDIT=done
  ```
- **过关门禁**：GCP Billing 页面可见有效结算账号且已关联赠金（或用户明确接受按量计费）。

### Stage 2：GCP 项目、API 与 `gcloud` 认证（`STAGE_GCP`）

- **工具**：`gcloud` CLI（必要时用浏览器在 GCP Console 绑定结算）
- **动作**：
  1. 认证：`gcloud auth login`（如未登录，由用户在弹出的浏览器完成登录）。
  2. 选定或创建项目（推荐新建独立项目避免影响其他业务）：
     ```bash
     gcloud projects list
     # 如需新建：
     # gcloud projects create "<project-id>" --name="gcp-proxy-stack"
     gcloud config set project "<project-id>"
     ```
  3. 绑定结算账号并开启核心 API：
     ```bash
     gcloud billing projects link "<project-id>" --billing-account="<billing-account-id>"
     gcloud services enable compute.googleapis.com iap.googleapis.com --project="<project-id>"
     ```
- **记账**：
  ```bash
  ./skill/scripts/state.sh set GCP_PROJECT="<project-id>" STAGE_GCP=done
  ```
- **过关门禁**：`gcloud billing projects describe "$GCP_PROJECT"` 显示 `billingEnabled: true`，且 `compute.googleapis.com` 与 `iap.googleapis.com` 均已启用。

### Stage 3：DuckDNS Token 与三条子域（`STAGE_DUCK`）

- **工具**：浏览器自动化（详见 [references/browser-playbooks.md](./references/browser-playbooks.md#stage-3-duckdns-token-与三条子域)）
- **动作**：
  1. 打开 `https://www.duckdns.org`，由用户完成登录（OAuth + 可能的验证码）。
  2. 读取页面顶部的账号 `token`（UUID 格式），注意此 Token 无法在线重置，切勿泄露。
  3. 检查当前已用域名数（免费上限 5 条，需留出 3 个名额）。
  4. 选一个全局不冲突的短前缀 `<prefix>`（如 `gcp-<4位随机字母数字>`），依次申请 3 条子域：
     - `<prefix>-tw` → `<prefix>-tw.duckdns.org`
     - `<prefix>-jp` → `<prefix>-jp.duckdns.org`
     - `<prefix>-sg` → `<prefix>-sg.duckdns.org`
- **记账**：
  ```bash
  ./skill/scripts/state.sh set \
    DDNS_PREFIX="<prefix>" \
    DDNS_TOKEN="<duckdns-token>" \
    STAGE_DUCK=done
  ```
- **过关门禁**：3 条子域全部出现在 DuckDNS 域名列表中，且已获取 36 位 `DDNS_TOKEN`。

### Stage 4：Cloudflare 认证与面板域名（`STAGE_CF`）

- **工具**：`wrangler` CLI（如需确认自定义域 Zone，辅以浏览器，见 [references/browser-playbooks.md](./references/browser-playbooks.md#stage-4-cloudflare-与面板域名)）
- **动作**：
  1. 检查登录：`npx --yes wrangler@4 whoami`；未登录则执行 `npx --yes wrangler@4 login`（用户浏览器授权）。
  2. 获取 `CF_ACCOUNT_ID`（32 位 hex）与账号邮箱。
  3. 确定 `PANEL_HOST`：
     - **有 Cloudflare 托管的自定义域**：填子域名（如 `gcp.example.com`），不要带 `https://`，部署时 Worker 会自动绑定 `custom_domain = true`。
     - **无自定义域**：留空 `PANEL_HOST=""`，部署时 `setup.sh` 会自动捕获 `*.workers.dev`（`render-wrangler.py` 会忽略 `.workers.dev` 后缀，不会生成非法 `custom_domain` 路由，重跑安全）。
- **记账**：
  ```bash
  ./skill/scripts/state.sh set \
    CF_ACCOUNT_ID="<32位账号ID>" \
    CF_EMAIL="<cf-email>" \
    PANEL_HOST="<custom-domain-or-empty>" \
    STAGE_CF=done
  ```
- **过关门禁**：`npx --yes wrangler@4 whoami` 成功返回目标账号。

### Stage 5：部署控制面、三地节点与预热密钥（`STAGE_DEPLOY`）

> 完整命令、无自定义域回填步骤与预热脚本见 [references/deploy-and-verify.md](./references/deploy-and-verify.md)。

按以下 5 个子步骤依次执行，**每一步都有不可跳过的工程原因**：

1. **预写 `deploy.env` 并运行 `setup.sh`**：把账本中的参数写入仓库根目录 `deploy.env`（已 `.gitignore`，含 `MACHINE_TYPE`、`GCP_PROJECT`、`CF_ACCOUNT_ID`、`PANEL_HOST`、`DDNS_PREFIX`、`DUCK_TOKEN`、`QUOTA_GIB=200`、`SNI=www.apple.com`），先跑 `./setup.sh --dry-run < /dev/null` 核对，再跑 `./setup.sh < /dev/null`。
   - `setup.sh` 会先部署 Worker（无自定义域时自动捕获 `https://*.workers.dev` 为 `PANEL_URL`）、写入 `MASTER_KEY` / `DASH_KEY` / `SUB_TOKEN` / `REPORT_TOKEN` / `GCP_SA_*` / `DUCK_TOKEN`，再渲染节点脚本并创建三台 VM（可幂等重跑）。
2. **确认 DuckDNS 密钥生效并立即同步**：
   - 调用 `GET ${PANEL_URL}/api/dns?k=${DASH_KEY}`；若返回 `hasToken: false`（例如后补 Token），再调 `POST ${PANEL_URL}/api/secret?k=${DASH_KEY}`（`{"kind":"duck","token":"..."}`）加密入库并重试 `GET /api/dns`。
3. **三节点依次预热回报公钥（关键）**：
   - Worker 只有在节点开机、本地执行 `sing-box generate reality-keypair` 并 `POST /api/node/ack` 后，才把该区加入订阅。`setup.sh` 会立刻关闭第 2、3 台冷备机，因此必须通过 `POST /api/power` 依次拉起尚未回报公钥（`secrets.nodes.<id>.hasKey == false`）的节点，等 `hasKey` 变 `true` 后再切下一台，最后切回用户首选主用地区（如 `tw`）。
4. **防火墙收口**：确认该项目无其他依赖公网 22 端口的机器后，删除 `default-allow-ssh`（保留 `proxy-443` 与 `proxy-ssh-iap`）。
5. **回填账本**：
   ```bash
   ./skill/scripts/state.sh import .
   ./skill/scripts/state.sh set PANEL_URL="<最终面板URL>" STAGE_DEPLOY=done
   ```
- **过关门禁**：`/api/state?force=1` 返回 `controlEnabled: true`、`secrets.duck: true`、`secrets.broken: ""`，三台节点 `hasKey` 全为 `true`，且仅 1 台处于 `RUNNING`。

### Stage 6：端到端验收与交付（`STAGE_VERIFY`）

按 [references/deploy-and-verify.md#端到端验收清单](./references/deploy-and-verify.md#端到端验收清单) 逐项验证：

1. **控制面健康**：`GET /healthz` 返回 `ok`；`GET /api/state?k=$DASH_KEY&force=1` 无 `cron.err`。
2. **订阅完整性**：
   - `GET /sub/<SUB_TOKEN>` 解码 Base64 后包含 **6 条** `vless://` 链接（3 区 × 固定名 + 剩余流量名）。
   - `GET /sub/<SUB_TOKEN>?target=clash` 返回合法 YAML 且包含全部 6 个节点。
3. **DuckDNS 生效**：`dig +short <prefix>-<主区>.duckdns.org @1.1.1.1` 返回 IP 与当前 `RUNNING` 节点公网 IP 一致。
4. **节点 REALITY 握手自检**：通过 IAP SSH 在当前运行节点执行 `node/test-node.template.sh`，确认 `CONFIG_OK` 且经本地 socks5 访问 `https://ipinfo.io/json` 返回该节点公网 IP。
5. **记账收尾**：
   ```bash
   ./skill/scripts/state.sh set LAST_VERIFY="$(date -u +%FT%TZ)" STAGE_VERIFY=done
   ./skill/scripts/state.sh stages
   ```

---

## 最终交付模板

验收全部通过后，向用户输出以下精简交付包（避免输出 `MASTER_KEY` / `GCP_SA_KEY`）：

- **控制台首登地址**（点击一次自动种 30 天 HttpOnly Cookie）：`<PANEL_URL>/?k=<DASH_KEY>`
- **通用订阅（Shadowrocket / v2rayN 等）**：`<PANEL_URL>/sub/<SUB_TOKEN>`
- **Clash / Stash / Mihomo 订阅**：`<PANEL_URL>/sub/<SUB_TOKEN>?target=clash`
- **当前运行状态**：哪个区开机、另两区已冷备、3 条 DuckDNS 域名清单、预算告警状态
- **日常操作提示**：
  - 切区：打开面板点目标地区的「切换到这里」（滚动切换，不断线、无需重导订阅）。
  - 轮换密钥：面板底部「密钥库与轮换」一键触发，60 秒内生效，客户端刷新一次订阅即可。
  - 备份提醒：妥善保存 `node/config.sh` 中的 `MASTER_KEY` 与 `DASH_KEY`（均已 `.gitignore`，切勿提交 Git）。
