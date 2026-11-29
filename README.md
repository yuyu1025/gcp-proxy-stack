# gcp-proxy-stack

基于 Google Cloud 三台轻量实例（台湾 / 东京 / 新加坡）、DuckDNS 与 Cloudflare Worker 构建的 **sing-box (VLESS + XTLS Vision + REALITY)** 代理栈，并内置**全链路 AI Agent 部署 Skill**。

## 背景与方案概述

- **灵感来源**：源自 X 推文 [@0xtutututu](https://x.com/0xtutututu/status/2126004895795007807) 的低成本建站思路——利用 Google Developer Program / Google AI Pro 每月 `$10` GCP 赠金，在亚洲三地部署轻量 VM（**单台开机、两台关机冷备**）、采用 Standard 网络层级 + 临时公网 IP + DuckDNS 动态域名，在免费额度内将月净自费压到 **`$0–1`**。
- **方案演进**：在原方案基础上补齐生产可用性与自动化：
  1. **控制面与订阅面（Cloudflare Worker + KV）**：对外提供统一控制台与单个固定订阅地址（3 区 × 固定名 / 剩余流量名 = 6 条入口），支持 Base64 与 Clash YAML，切换地区**无需重新导入订阅**。
  2. **无感滚动切区**：切区时先拉起目标实例，待其开机自检并回报 `/api/ready` 后再关闭旧机，重叠窗口内客户端不断线。
  3. **零明文凭据与本地私钥**：节点凭据与外部 Token 以 AES-256-GCM 加密存 KV，主密钥仅存 Worker Secret；REALITY 私钥仅在节点本地生成保存（`600`），永不出节点，支持一键轮换并在 60 秒内自动生效。
  4. **全链路 AI Agent 交付**：配套 [skill/SKILL.md](skill/SKILL.md)，让 AI Agent 串联**浏览器自动化**（领赠金、开 GCP 结算与预算告警、申请 DuckDNS Token/子域）与 **CLI 工具链**（`gcloud`、`wrangler`、`setup.sh`），配合断点账本一键完成从零开通到端到端验收。

## 架构总览

```text
                        ┌─────────────────────────────────────────┐
   客户端 / 浏览器 ─────▶│ Cloudflare Worker (控制面 + 订阅面)      │
                        │  ├ GET  /                控制台 UI       │
                        │  ├ GET  /sub/<token>     订阅（6 条）     │
                        │  ├ POST /api/power       滚动开关机       │
                        │  ├ ANY  /api/rotate      密钥轮换         │
                        │  ├ GET  /api/node/config 下发目标代次     │
                        │  ├ POST /api/node/ack    接收节点公钥     │
                        │  ├ POST /api/report      流量上报         │
                        │  ├ POST /api/ready       开机就绪回报     │
                        │  └ Cron (* * * * *)      收尾切换 + DDNS  │
                        │  KV (STATE)：AES-256-GCM 分区加密密钥库   │
                        └────────────────────┬────────────────────┘
                                             │ Compute API (SA JWT: get/start/stop)
                        ┌────────────────────┼────────────────────┐
                        ▼                    ▼                    ▼
                  gcp-tw-proxy         gcp-jp-proxy         gcp-sg-proxy
                  asia-east1-b         asia-northeast1-b    asia-southeast1-b
                  sing-box + REALITY   sing-box + REALITY   sing-box + REALITY
                  ├ 私钥仅存本机 /etc/sing-box/reality.key (600)
                  ├ 每 60s 同步凭据代次，变更时本地重生密钥对并回报公钥
                  └ 每 5m 上报网卡出向流量 tx_bytes
```

## 目录结构

| 路径 | 说明 |
|---|---|
| `skill/` | **AI Agent 全链路部署 Skill**：主手册 [skill/SKILL.md](skill/SKILL.md)、断点账本 `scripts/state.sh`、浏览器与 CLI 验收手册 `references/` |
| `setup.sh` | 交互 / 非交互一键部署脚本（建防火墙、最小权限服务账号、三台 VM、KV、部署 Worker 与写入 secrets），支持 `--dry-run` / `--force` |
| `node/` | 节点侧：开机模板 `startup-script.template.sh`、端到端自检 `test-node.template.sh`、渲染脚本 `render.sh`、本地 CLI 切换 `node.sh`，详见 [node/README.md](node/README.md) |
| `worker/` | 控制面：Worker 源码 `src/`、模板 `wrangler.example.toml`、配置生成器 `render-wrangler.py`、切区观察脚本 `watch.py`，详见 [worker/README.md](worker/README.md) |
| `.github/workflows/` | CI 校验（`verify.yml`）、手动渲染节点脚本（`render-node-scripts.yml`）、手动部署 Worker（`deploy-worker.yml`） |

> 仓库内**不包含任何真实凭据或资源 ID**。以下本地生成物均不应入库：`deploy.env`、`node/config.sh`、`node/startup-script.sh`、`node/test-node.sh`、`worker/wrangler.toml`。

## 前置条件

- **账号**：Google Cloud 账号（绑定结算 / 赠金）、Cloudflare 免费账号（Workers + KV）、DuckDNS 账号（或自备域名）。
- **本地工具**：`gcloud`、`node` / `npx`、`python3`、`curl`、`openssl`（可选 `dig`）。

## 快速开始

### 方式一：AI Agent 全链路部署（推荐从零开始）

将 [skill/SKILL.md](skill/SKILL.md) 交给具备浏览器与终端能力的 AI Agent（或安装 `skill/` 到你的 Agent skills 目录），直接发起指令即可：

> 「按 `skill/SKILL.md` 帮我从零部署 gcp-proxy-stack 并验收订阅。」

Agent 会按 6 个阶段推进，并用 `skill/scripts/state.sh` 在本机记录断点（中途可随时续跑）：
1. 浏览器核对/申领 GCP 赠金，确认结算账号与毛/净双预算告警；
2. `gcloud` 创建或选定项目、绑定结算并启用 Compute / IAP API；
3. 浏览器登录 DuckDNS 获取 Token 并申请三地子域（`<prefix>-tw/jp/sg`）；
4. `wrangler` 登录 Cloudflare 并确认面板域名（自定义域或 `workers.dev`）；
5. 自动执行 `setup.sh`、写入 DuckDNS 密钥到 Worker、依次预热三台节点回报公钥（补齐 6 条订阅）；
6. 端到端验收订阅、DuckDNS 解析与 IAP 节点 REALITY 握手，输出面板与订阅地址。

> 遇登录、2FA、人机验证或绑卡时，Agent 会自动暂停交由你手动完成。

### 方式二：本地一键脚本（已备好 GCP / DuckDNS / CF）

提前执行 `gcloud auth login` 与 `npx wrangler login`，然后运行：

```bash
./setup.sh --dry-run   # 预览将执行的命令，不创建任何资源
./setup.sh             # 交互式部署（输入保存在 deploy.env，重跑复用）
```

部署后注意两点：
- 脚本默认机型为 **`f1-micro`**（贴合 `$10/月` 赠金；按需可改为 `e2-micro`），且会自动先部署 Worker、捕获 `workers.dev` 地址（无自定义域时）并写入 `DUCK_TOKEN` 种子。
- 首次部署只保留首台节点运行，建议在面板依次切起另外两台冷备机各一次，待其回报公钥后，订阅即可输出全部 6 条入口；最后切回主用地区即可（无自定义域时若需重跑 `./setup.sh`，先清空 `deploy.env` 中的 `PANEL_HOST`，详见 [skill/references/deploy-and-verify.md](skill/references/deploy-and-verify.md)）。

### 方式三：手动部署

<details>
<summary>展开查看完整手动部署步骤</summary>

#### 1. 准备 GCP 防火墙与最小权限服务账号

```bash
export GCP_PROJECT="<your-gcp-project-id>"
export SA_EMAIL="cf-proxy-panel@${GCP_PROJECT}.iam.gserviceaccount.com"

gcloud services enable compute.googleapis.com iap.googleapis.com --project="$GCP_PROJECT"

# 放行公网 443，SSH 仅允许 IAP 隧道
gcloud compute firewall-rules create proxy-443 --project="$GCP_PROJECT" \
  --direction=INGRESS --action=ALLOW --rules=tcp:443 --source-ranges=0.0.0.0/0 --target-tags=proxy-443
gcloud compute firewall-rules create proxy-ssh-iap --project="$GCP_PROJECT" \
  --direction=INGRESS --action=ALLOW --rules=tcp:22 --source-ranges=35.235.240.0/20

# 创建仅含 get/start/stop 权限的自定义角色与服务账号
gcloud iam service-accounts create cf-proxy-panel --project="$GCP_PROJECT" --display-name="CF proxy panel"
gcloud iam roles create proxyPowerSwitch --project="$GCP_PROJECT" \
  --title="Proxy power switch" \
  --permissions=compute.instances.get,compute.instances.start,compute.instances.stop
gcloud projects add-iam-policy-binding "$GCP_PROJECT" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="projects/${GCP_PROJECT}/roles/proxyPowerSwitch" --condition=None
```

#### 2. 部署 Cloudflare Worker

```bash
cd worker
npx wrangler kv namespace create STATE     # 记录输出的 namespace id
cp wrangler.example.toml wrangler.toml     # 填入 account_id、KV id、GCP_PROJECT、NODES_JSON（及可选自定义域名）
npx wrangler deploy

# 写入必需的 Worker Secrets
openssl rand -base64 32 | npx wrangler secret put MASTER_KEY
npx wrangler secret put DASH_KEY           # 面板访问口令
npx wrangler secret put SUB_TOKEN          # 订阅路径 token
npx wrangler secret put REPORT_TOKEN       # 节点上报与拉取凭据鉴权，需与实例 metadata 一致
```

也可以通过环境变量直接生成 `wrangler.toml`：

```bash
CF_ACCOUNT_ID="<account-id>" KV_ID="<kv-id>" GCP_PROJECT="<project-id>" \
  PANEL_HOST="gcp.example.com" \
  NODES_JSON='[{"id":"tw","name":"台湾 · 台北","cn":"台湾","fixed":"台湾-台北","flag":"TW","region":"asia-east1","zone":"asia-east1-b","instance":"gcp-tw-proxy","host":"my-gcp-tw.duckdns.org"}]' \
  python3 render-wrangler.py
npx wrangler deploy
```

#### 3. 渲染开机脚本并创建节点

```bash
cd ../node
cp config.example.sh config.sh             # 填写 PANEL_URL 与 GCP_PROJECT
./render.sh                                # 生成 startup-script.sh（不含任何密钥）

# 以台湾节点为例（东京 asia-northeast1-b / 新加坡 asia-southeast1-b 同理）
# 实例名需遵循 gcp-<id>-proxy 约定，以便节点自动识别自身 NODE_ID
gcloud compute instances create gcp-tw-proxy \
  --project="$GCP_PROJECT" \
  --zone=asia-east1-b --machine-type=f1-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=10GB --boot-disk-type=pd-standard \
  --network-interface=network-tier=STANDARD,subnet=default \
  --tags=proxy-443 \
  --metadata-from-file=startup-script=startup-script.sh \
  --metadata=report-token="<与 Worker 的 REPORT_TOKEN 一致>"
```

开机脚本幂等执行：开启 BBR → 安装 sing-box → 从 `<PANEL_URL>/agent.sh` 安装 `proxy-agent.timer` → 回报 `/api/ready`（`/var/log/proxy-setup.log` 出现 `BOOTSTRAP_DONE` 即完成）。

</details>

### 方式四：GitHub Actions 部署

Fork 后在仓库 `Settings → Secrets and variables → Actions` 配置以下项，手动触发 `deploy-worker` / `render-node-scripts` 即可，无需将任何 ID 入库：
- **Secrets**：`CLOUDFLARE_API_TOKEN`（`Workers Scripts:Edit` + `Workers KV:Edit`）、`CF_ACCOUNT_ID`、`KV_ID`，可选 `MASTER_KEY` / `DASH_KEY` / `SUB_TOKEN` / `REPORT_TOKEN`
- **Variables**：`GCP_PROJECT`（必需）、`PANEL_URL`、`PANEL_HOST` / `NODES_JSON` / `QUOTA_GIB` / `VLESS_SNI`（可选）

## 日常使用

1. **登录控制台**：首次访问 `https://<面板域名>/?k=<DASH_KEY>` 写入 30 天 `HttpOnly` Cookie，后续直接访问域名即可。
2. **导入订阅**（固定 6 条入口：每区「固定名」供规则引用 +「剩余流量名」实时查看额度）：
   - Shadowrocket / v2rayN：`https://<面板域名>/sub/<SUB_TOKEN>`
   - Clash / Stash / Mihomo：`https://<面板域名>/sub/<SUB_TOKEN>?target=clash`（Clash UA 也会自动返回 YAML）
3. **无感切区**：在面板点目标节点的「切换到这里」，待新机就绪自动关旧机；客户端直接切选对应地区，无需重导订阅（关机节点仍保留在订阅中，但需先在面板开机才能连上）。
4. **一键轮换密钥**：在面板底部「密钥库与轮换」触发，或调用 `curl "https://<面板域名>/api/rotate?k=<DASH_KEY>&node=all"`；节点 60 秒内本地重生 REALITY 密钥对并回报公钥，客户端刷新一次订阅即可。
5. **本地 CLI 备用**：`./node/node.sh status | tw | jp | sg | off`（直接先关后开，日常建议以面板滚动切换为准）。

## 密钥安全与成本速览

### 密钥分层存储

| 凭据 / 密钥 | 存储位置 | 说明 |
|---|---|---|
| AES-256-GCM 主密钥 | Worker Secret `MASTER_KEY` | 唯一加密根密钥（32 字节 Base64 / 64 位 Hex），建议另行备份 |
| 节点 UUID / `short_id` / REALITY 公钥 | KV `sec:nodes:v1`（密文） | 两阶段轮换提交；分区隔离（`nodes` / `gcp` / `duck`）防覆盖 |
| REALITY 私钥 | 仅节点 `/etc/sing-box/reality.key`（`600`） | **永不离开节点**，由 `sing-box generate reality-keypair` 本地生成 |
| GCP 服务账号 / DuckDNS Token | KV `sec:gcp:v1`、`sec:duck:v1`（密文） | 面板粘贴入库；GCP SA 仅绑 `proxyPowerSwitch`（`get/start/stop`） |

> 注意：不要用 OpenSSL / Python 手算 X25519 公钥（实测会导致 REALITY 握手失败），一律由节点 `sing-box` 生成。

### 月成本估算（未计赠金）

按三台 `f1-micro` + 10 GB `pd-standard` + Standard 网络层级测算：

| 场景 | 构成 | 估算月费 |
|---|---|---|
| **单台运行 + 两台冷备（推荐）** | 1 台算力（$4.6–6.6）+ 1 个活跃外部 IPv4（$3.65）+ 3 块 10 GB 磁盘（$1.36） | **约 $9.9 – $10.6 / 月** |
| **三台全开** | 三台算力 + 三个活跃 IPv4 + 磁盘 | **约 $17+ / 月** |

配合 `$10/月` 赠金且流量在免费额度内时，净自费约 **`$0–1/月`**。建议在 GCP Billing 设置毛支出与净支出双预算告警。

> **流量口径提示**：面板与订阅按「每区 200 GB、三区合计 600 GB」展示便于分区域观察；GCP 官方定价页对 Standard 免费出网的表述为「账号级每月前 200 GiB 免费」，超出约 `$0.11/GiB`，以 GCP Billing 账单为准。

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

# 实时观察滚动切区
PANEL_BASE="https://<面板域名>" DASH_KEY="<口令>" python3 worker/watch.py jp 20
```

常用调试接口：`GET /healthz`（存活）、`GET /api/state?k=<DASH_KEY>&force=1`（实时状态与 `cron.err`）、`GET /api/dns?k=<DASH_KEY>`（强刷 DuckDNS）、`POST /api/reconcile?k=<DASH_KEY>`（手动收尾切区）。

CI 校验（`.github/workflows/verify.yml`）在每次 push/PR 时自动检查 Shell/Python 语法、Worker esbuild 打包、`wrangler.example.toml` 与生成器键一致，以及扫描明文 UUID/私钥和硬编码 Cloudflare 资源 ID。
