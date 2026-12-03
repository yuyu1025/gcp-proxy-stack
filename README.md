# gcp-proxy-stack

**把每月 `$10` GCP 赠金，打造成一套零明文密钥、Cloudflare Zero Trust 保护、支持无感切区与 AI Agent 全链路交付的亚洲三地 `sing-box`（VLESS + XTLS Vision + REALITY）代理栈。**

![Protocol](https://img.shields.io/badge/Protocol-VLESS%20%2B%20Vision%20%2B%20REALITY-0ea5e9)
![Control Plane](https://img.shields.io/badge/Control%20Plane-Cloudflare%20Worker%20%2B%20KV-f38020)
![Auth](https://img.shields.io/badge/Auth-Cloudflare%20Zero%20Trust%20(RS256)-10b981)
![Cost](https://img.shields.io/badge/Monthly%20Cost-%240--1%20(with%20%2410%20credit)-22c55e)
![Skill](https://img.shields.io/badge/AI%20Agent-Built--in%20Deploy%20Skill-8b5cf6)

[核心特性](#核心特性) · [架构总览](#架构总览) · [快速开始](#快速开始) · [日常使用](#日常使用) · [安全与成本](#密钥安全与成本速览) · [运维排障](#运维排障与-ci)

![GCP 节点控制台](docs/assets/panel-dashboard.png)

---

## 为什么做这个项目

灵感源自 X 推文 [@0xtutututu](https://x.com/0xtutututu/status/2126004895795007807)：利用 Google Developer Program / Google AI Pro 每月 `$10` GCP 赠金，在 **台湾 / 东京 / 新加坡** 部署三台轻量实例（**单台开机 + 两台冷备**、Standard 网络层 + 临时 IP + DuckDNS），把月净自费压到 **`$0–1`**。

但手搓三台节点很快会遇到现实问题：切区要手动开关机、换 IP 要管 DDNS、订阅和密钥散落各处、重装全靠记忆。`gcp-proxy-stack` 把它做成了真正可长期维护的生产级个人控制面：

## 核心特性

| 维度 | 设计实现 |
|---|---|
| 💰 **极致低成本** | 亚洲三地 `f1-micro` 单台开机 + 两台冷备，搭配 `$10/月` 赠金净自费 **`$0–1/月`**；Worker 与 Zero Trust 均跑在 Cloudflare 免费层 |
| 🛡️ **Zero Trust 零信任面板** | 管理面收敛于 `/admin/*`，通过 **`cf zero-trust` CLI** 建单个 Access 应用即可保护（**零 Bypass 规则**）；Worker 内部纯 WebCrypto `RS256` 强验签，直连 `*.workers.dev` 同样拦截 |
| 🔐 **零明文密钥库 + 懒签发订阅** | 订阅 Token **不预设在环境变量**，管理界面首次获取时才签发；连同节点凭据、GCP SA、DuckDNS Token 均以 `AES-256-GCM` 分区加密存 KV，**REALITY 私钥永不出节点** |
| 🔄 **统一「轮换订阅」** | 取消碎片化轮换入口——点一次「轮换订阅」同步完成：**作废旧订阅链接 + 全部节点排入新密钥 + 自动重启当前运行节点立即生效** |
| ⚡ **无感滚动切区** | 切区时先拉起目标机，待其自检回报 `/api/ready` 再关闭旧机；固定 6 条订阅（每区固定名 + 剩余流量名），**切区不断线、无需重导订阅** |
| 🤖 **AI Agent 全链路 Skill** | 内置 [skill/SKILL.md](skill/SKILL.md) 与断点账本 `state.sh`，AI Agent 可串联浏览器自动化（领赠金、DuckDNS）与 CLI（`gcloud` / `wrangler` / `cf`）从零部署到端到端验收 |

---

## 架构总览

```text
                        ┌──────────────────────────────────────────┐
   浏览器 / CLI ────────▶│ Cloudflare Access (<host>/admin/*)       │
                        │   └─ Email OTP / IdP / Service Token     │
                        └────────────────────┬─────────────────────┘
                                             │ Cf-Access-Jwt-Assertion (RS256)
                        ┌────────────────────▼─────────────────────┐
   客户端 / 节点 ───────▶│ Cloudflare Worker (控制面 + 订阅面)       │
                        │  ├ GET  /                302 → /admin/   │
                        │  ├ GET  /admin/          控制台 UI (ZT)  │
                        │  ├ POST /admin/api/sub-token 签发/统一轮换│
                        │  ├ POST /admin/api/power 滚动开关机      │
                        │  ├ GET  /sub/<token>     订阅（6 条）    │
                        │  ├ GET  /api/node/config 下发目标代次    │
                        │  ├ POST /api/node/ack    接收节点公钥    │
                        │  ├ POST /api/report      流量上报        │
                        │  ├ POST /api/ready       开机就绪回报    │
                        │  └ Cron (* * * * *)      收尾切换 + DDNS │
                        │  KV (STATE)：AES-256-GCM 分区加密密钥库  │
                        │   (sec:nodes / sec:sub / sec:gcp / duck) │
                        └────────────────────┬─────────────────────┘
                                             │ Compute API (SA JWT: get/start/stop/reset)
                        ┌────────────────────┼────────────────────┐
                        ▼                    ▼                    ▼
                  gcp-tw-proxy         gcp-jp-proxy         gcp-sg-proxy
                  asia-east1-b         asia-northeast1-b    asia-southeast1-b
                  sing-box + REALITY   sing-box + REALITY   sing-box + REALITY
                  ├ 私钥仅存本机 /etc/sing-box/reality.key (600)
                  ├ 每 60s 同步凭据代次，变更时本地重生密钥对并回报公钥
                  └ 每 5m 上报网卡出向流量 tx_bytes
```

### 目录结构

| 路径 | 说明 |
|---|---|
| `skill/` | **AI Agent 全链路部署 Skill**：主手册 [skill/SKILL.md](skill/SKILL.md)、断点账本 `scripts/state.sh`、浏览器与 CLI 验收手册 `references/` |
| `setup.sh` | 一键幂等部署脚本（GCP 防火墙/最小权限角色/三台 VM + CF KV/Worker/`cf zero-trust` Access），支持 `--dry-run` / `--force` |
| `worker/` | Cloudflare Worker 控制面（`src/access.js`、`src/secretstore.js`、`src/index.js`、`src/ui.js` 等），详见 [worker/README.md](worker/README.md) |
| `node/` | 节点开机模板 `startup-script.template.sh`、REALITY 自检 `test-node.template.sh`、本地 CLI 切换 `node.sh`，详见 [node/README.md](node/README.md) |
| `.github/workflows/` | CI 校验（`verify.yml`）、手动渲染节点脚本（`render-node-scripts.yml`）、手动部署 Worker（`deploy-worker.yml`） |

> 仓库内**不含任何真实凭据或资源 ID**。本地生成物（`deploy.env`、`node/config.sh`、`node/startup-script.sh`、`node/test-node.sh`、`worker/wrangler.toml`）均已 `.gitignore`。

---

## 快速开始

**前置条件**：Google Cloud 账号（绑定结算/赠金）、Cloudflare 免费账号（Workers + KV + Zero Trust）、DuckDNS 账号；本地安装 `gcloud`、`node`/`npx`、`cf`（Cloudflare CLI）、`python3`、`curl`、`openssl`。

### 方式一：交给 AI Agent 全链路部署（推荐从零开始）

将本仓库的 [skill/SKILL.md](skill/SKILL.md) 交给具备浏览器与终端能力的 AI Agent（Claude Code / Codex / Antigravity 等），直接发一句：

> 「按 `skill/SKILL.md` 帮我从零部署 gcp-proxy-stack 并验收订阅。」

Agent 会通过本机断点账本 `skill/scripts/state.sh` 分 6 阶段推进（遇登录、2FA、验证码或绑卡时自动暂停交由你接管）：
1. 浏览器核对/申领 GCP 赠金，确认结算账号与毛/净双预算告警；
2. `gcloud` 选定/创建项目、绑定结算并启用 Compute / IAP API；
3. 浏览器登录 DuckDNS 获取 Token 并申请三地子域（`<prefix>-tw/jp/sg`）；
4. `wrangler` 与 `cf` 登录 Cloudflare，确认面板域名与 Zero Trust 组织域名；
5. 自动执行 `setup.sh`（含 `cf zero-trust` 配置 Access 与 Service Token）、写入 DuckDNS 密钥并依次预热三台节点回报公钥；
6. 端到端验收 Zero Trust 拦截、订阅 Token 首次签发加密落盘、6 条订阅完整性、DuckDNS 解析与 IAP 节点 REALITY 握手。

### 方式二：本地一键脚本（已备好 GCP / DuckDNS / CF）

先完成三次 CLI 登录，再运行脚本：

```bash
gcloud auth login
npx --yes wrangler@4 login
cf auth login

./setup.sh --dry-run   # 预览将执行的命令，不创建任何资源
./setup.sh             # 交互式部署（参数写入 deploy.env，重跑幂等复用）
```

部署完成后只需两步即可开始使用：
1. 访问 `https://<面板域名>/`（自动跳 `/admin/` 完成 Cloudflare Zero Trust 登录），在「订阅地址」栏点**「首次签发并获取」**生成并加密存入 KV。
2. 首次部署默认仅保留首台节点运行，在面板依次切起另外两台冷备机各一次（待其回报公钥后即齐备 6 条订阅），最后切回主用地区。

### 方式三：手动部署 / GitHub Actions

<details>
<summary>展开查看手动部署步骤</summary>

#### 1. GCP 防火墙与最小权限服务账号

```bash
export GCP_PROJECT="<your-gcp-project-id>"
export SA_EMAIL="cf-proxy-panel@${GCP_PROJECT}.iam.gserviceaccount.com"

gcloud services enable compute.googleapis.com iap.googleapis.com --project="$GCP_PROJECT"

# 放行公网 443，SSH 仅允许 IAP 隧道
gcloud compute firewall-rules create proxy-443 --project="$GCP_PROJECT" \
  --direction=INGRESS --action=ALLOW --rules=tcp:443 --source-ranges=0.0.0.0/0 --target-tags=proxy-443
gcloud compute firewall-rules create proxy-ssh-iap --project="$GCP_PROJECT" \
  --direction=INGRESS --action=ALLOW --rules=tcp:22 --source-ranges=35.235.240.0/20

# 创建仅含 get/start/stop/reset 与 zoneOperations.get 权限的自定义角色与服务账号
gcloud iam service-accounts create cf-proxy-panel --project="$GCP_PROJECT" --display-name="CF proxy panel"
gcloud iam roles create proxyPowerSwitch --project="$GCP_PROJECT" \
  --title="Proxy power switch" \
  --permissions=compute.instances.get,compute.instances.start,compute.instances.stop,compute.instances.reset,compute.zoneOperations.get
gcloud projects add-iam-policy-binding "$GCP_PROJECT" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="projects/${GCP_PROJECT}/roles/proxyPowerSwitch" --condition=None
```

#### 2. Cloudflare Worker 与 Zero Trust (`cf` CLI)

```bash
cd worker
npx --yes wrangler@4 kv namespace create STATE   # 记录输出的 namespace id
cp wrangler.example.toml wrangler.toml           # 填入 account_id、KV id、GCP_PROJECT、NODES_JSON 与域名
npx --yes wrangler@4 deploy

# 写入必需 Worker Secrets（订阅 Token 由管理界面首次获取时签发，无需预设 SUB_TOKEN）
openssl rand -base64 32 | npx --yes wrangler@4 secret put MASTER_KEY
npx --yes wrangler@4 secret put REPORT_TOKEN     # 与节点 metadata 中的 report-token 保持一致

# 使用 Cloudflare CLI 配置 Zero Trust（仅保护 <host>/admin/*，零 Bypass 应用）
export CLOUDFLARE_ACCOUNT_ID="<your-cf-account-id>"
cf zero-trust organizations list -q
cf zero-trust access policies create --name "gcp-proxy-panel: allow me" \
  --decision allow --include '[{"email":{"email":"you@example.com"}}]' -q
cf zero-trust access applications create --body '{
  "name": "GCP Proxy Panel",
  "type": "self_hosted",
  "domain": "gcp.example.com/admin/*",
  "destinations": [{"type": "public", "uri": "gcp.example.com/admin/*"}],
  "session_duration": "24h",
  "http_only_cookie_attribute": true,
  "policies": [{"id": "<reusable-policy-id>", "precedence": 1}]
}' -q
# 将 auth_domain 与返回的 aud 填入 wrangler.toml 的 [vars]（ACCESS_TEAM_DOMAIN / ACCESS_AUD）后重新 deploy
```

#### 3. 渲染开机脚本并创建三地节点

```bash
cd ../node
cp config.example.sh config.sh                   # 填写 PANEL_URL 与 GCP_PROJECT
./render.sh                                      # 生成 startup-script.sh（不含任何密钥）

# 以台湾节点为例（东京 asia-northeast1-b / 新加坡 asia-southeast1-b 同理）
gcloud compute instances create gcp-tw-proxy \
  --project="$GCP_PROJECT" \
  --zone=asia-east1-b --machine-type=f1-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=10GB --boot-disk-type=pd-standard \
  --network-interface=network-tier=STANDARD,subnet=default \
  --tags=proxy-443 \
  --metadata-from-file=startup-script=startup-script.sh \
  --metadata=report-token="<与 Worker 的 REPORT_TOKEN 一致>",node-id=tw
```

开机脚本幂等执行：开启 BBR → 安装 `sing-box` → 从 `<PANEL_URL>/agent.sh` 安装 `proxy-agent.timer` → 回报 `/api/ready`（`/var/log/proxy-setup.log` 出现 `BOOTSTRAP_DONE` 即完成）。

</details>

<details>
<summary>展开查看 GitHub Actions 部署配置</summary>

Fork 后在仓库 `Settings → Secrets and variables → Actions` 配置以下项，手动触发 `deploy-worker` / `render-node-scripts` 即可，无需将任何 ID 入库：
- **Secrets**：`CLOUDFLARE_API_TOKEN`（`Workers Scripts:Edit` + `Workers KV:Edit`）、`CF_ACCOUNT_ID`、`KV_ID`，可选 `MASTER_KEY` / `REPORT_TOKEN`
- **Variables**：`GCP_PROJECT`（必需）、`PANEL_URL`、`PANEL_HOST`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`NODES_JSON` / `QUOTA_GIB` / `VLESS_SNI`（可选）

</details>

---

## 日常使用

1. **登录控制台**：访问 `https://<面板域名>/`（自动 `302` 跳转 `/admin/`），通过 Cloudflare Zero Trust（Email OTP / 已配 IdP）完成认证。
2. **获取与导入订阅**（固定 6 条入口：每区「固定名」供分流规则引用 +「剩余流量名」直看余量）：
   - 在控制台「订阅地址」栏点**「首次签发并获取 / 获取订阅链接」**（Token 以 `MASTER_KEY` 加密存 KV，不在 HTML 里明文暴露）。
   - Shadowrocket / v2rayN：`https://<面板域名>/sub/<token>`（支持一键导入 Shadowrocket）
   - Clash / Stash / Mihomo：`https://<面板域名>/sub/<token>?target=clash`（Clash UA 自动返回 YAML）
3. **无感切区**：在面板点目标地区「切换到这里」，新机就绪后自动关旧机；客户端直接切选地区即可，**无需重新导入订阅**。
4. **统一轮换订阅与密钥**：怀疑泄露时，点面板「订阅地址」栏的**「轮换订阅」**（或用 Service Token 调 `POST /admin/api/sub-token {"rotate":true}`），系统同步作废旧链接、全部节点排入新凭据，并自动重启当前运行节点立即生效；完成后在客户端导入新订阅地址即可。
5. **本地 CLI 备用**：`./node/node.sh status | tw | jp | sg | off`。

---

## 密钥安全与成本速览

### 密钥分层存储

| 凭据 / 密钥 | 存储位置 | 说明 |
|---|---|---|
| AES-256-GCM 主密钥 | Worker Secret `MASTER_KEY` | 唯一加密根密钥（32 字节 Base64 / 64 位 Hex），建议另行备份 |
| 节点 UUID / `short_id` / REALITY 公钥 | KV `sec:nodes:v1`（密文） | 两阶段提交；四分区隔离（`nodes` / `sub` / `gcp` / `duck`）防并发覆盖 |
| 订阅链接 Token | KV `sec:sub:v1`（密文） | **首次获取懒签发**，不随 HTML 下发；「轮换订阅」联动全部节点换新 |
| REALITY 私钥 | 仅节点 `/etc/sing-box/reality.key`（`600`） | **永不离开节点**，由 `sing-box generate reality-keypair` 本地生成 |
| GCP 服务账号 / DuckDNS Token | KV `sec:gcp:v1`、`sec:duck:v1`（密文） | 面板粘贴加密入库；GCP SA 仅绑 `proxyPowerSwitch`（`get/start/stop/reset` + `zoneOperations.get`） |
| 面板访问鉴权 | Cloudflare Zero Trust + Worker RS256 验签 | `<host>/admin/*` 单应用保护；CLI 使用独立 Service Token |

> 注意：不要用 OpenSSL / Python 手算 X25519 公钥（实测会导致 REALITY 握手失败），一律由节点 `sing-box` 生成。

### 月成本估算（未计赠金）

按三台 `f1-micro` + 10 GB `pd-standard` + Standard 网络层级测算：

| 场景 | 构成 | 估算月费 |
|---|---|---|
| **单台运行 + 两台冷备（推荐）** | 1 台算力（$4.6–6.6）+ 1 个活跃外部 IPv4（$3.65）+ 3 块 10 GB 磁盘（$1.36） | **约 $9.9 – $10.6 / 月** |
| **三台全开** | 三台算力 + 三个活跃 IPv4 + 磁盘 | **约 $17+ / 月** |

配合 `$10/月` 赠金且流量在免费额度内时，净自费约 **`$0–1/月`**。强烈建议在 GCP Billing 设置毛支出与净支出双预算告警。

> **赠金领取入口**：Google AI Pro / Google Developer Program 会员可在 [developers.google.com/program/my-benefits](https://developers.google.com/program/my-benefits) 领取并绑定每月 Cloud 赠金（按结算币种显示等值约 `$10 USD/月`）：

![Google Developer Program 每月 Cloud 赠金](docs/assets/gcp-monthly-credit.png)

> **流量口径提示**：面板与订阅按「每区 200 GB、三区合计 600 GB」展示便于分区域观察；GCP 官方定价页对 Standard 免费出网的表述为「账号级每月前 200 GiB 免费」，超出约 `$0.11/GiB`，以实际账单为准。

---

## 运维、排障与 CI

```bash
# IAP 隧道登录节点（不暴露公网 22 端口）
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap

# 查看初始化与节点代理日志（在节点上）
tail -n 50 /var/log/proxy-setup.log     # 出现 BOOTSTRAP_DONE 表示初始化完成
tail -n 50 /var/log/proxy-agent.log     # 流量上报与凭据同步记录

# 节点端到端自检（本地 socks5 回连自身 443 验证 REALITY 握手）
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap \
  --command="sudo bash -s" < node/test-node.template.sh

# 实时观察滚动切区（Zero Trust Service Token）
PANEL_BASE="https://<面板域名>" \
  CF_ACCESS_CLIENT_ID="<client-id>" CF_ACCESS_CLIENT_SECRET="<client-secret>" \
  python3 worker/watch.py jp 20
```

常用调试接口：`GET /healthz`（免鉴权存活）、`GET /admin/api/state?force=1`（实时状态与 `cron.err`）、`POST /admin/api/sub-token`（首次签发/获取订阅 Token；传 `{"rotate":true}` 统一轮换订阅、全部节点密钥并重启当前运行节点）、`POST /admin/api/dns`（强刷 DuckDNS）、`POST /admin/api/reconcile`（手动收尾切区）。CLI 调管理接口时携带 `-H "CF-Access-Client-Id: ..."` 与 `-H "CF-Access-Client-Secret: ..."`。

CI 校验（`.github/workflows/verify.yml`）在每次 push/PR 自动检查 Shell/Python 语法、Worker `esbuild` 打包、`wrangler.example.toml` 与生成器键一致，以及扫描明文 UUID/私钥和硬编码 Cloudflare 资源 ID。
