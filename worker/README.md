# GCP 节点控制台（Cloudflare Worker）

一个单文件 Cloudflare Worker，把三台 GCP 代理机（TW / JP / SG）包成「订阅 + 面板」：

- **订阅下发**：固定 6 个入口（三个地区 × 固定名 / 剩余流量名），换地区**不用重新导入订阅**。
- **流量统计**：节点每 5 分钟上报本月累计出向字节，面板显示「三地合计已用 / 剩余」以及每个地区各自的 200 GB 额度，订阅里的节点名也带该地区剩余流量。
- **滚动切换**：面板点一下 → 先拉起目标机，收到「就绪」回报后再关旧机，切换期间两台同时在跑，客户端不断线。
- **密钥管理**：主密钥存在 Worker secret，节点凭据（UUID / short_id / Reality 公钥）加密存 KV；轮换就是一条链接，节点自己重生密钥对再把公钥报回来，私钥从不离开节点。

线上地址：<https://gcp.example.com/>（首次用 `?k=<DASH_KEY>` 进入，会写 30 天 cookie）

## 订阅结构

```
台湾-台北             ← 固定名，供代理链/规则引用，永不改名
台湾-剩余 199.9GB     ← 同一个 host，名字里带「台湾」自己的剩余额度
日本-东京
日本-剩余 199.9GB
新加坡
新加坡-剩余 199.9GB
```

两条指向同一台机器、同一套 UUID/Reality 参数，只是显示名不同：要稳的引用固定名，要看流量看带数字的那条。

额度按**地区**各算一份 200 GB（合计 600 GB）：`台湾-剩余` 只减台湾自己的用量，日本、新加坡同理，每次拉订阅时重算。
`subscription-userinfo` 头给的是三地合计（used / 600 GB），客户端顶部的流量条按合计显示。

> 口径说明：GCP 定价页把 Standard 层级这项写作「账号级合计前 200 GB 免费」，官方措辞与我们的按区计量不完全一致。按区展示是为了「在客户端一眼看出哪个地区快用完」；即使真按合计结算，超出部分 $0.11/GB，前期流量小，差额可以忽略。

## 路由

| 路径 | 认证 | 说明 |
|---|---|---|
| `GET /` | `k` 参数或 `pk` cookie | 控制台页面 |
| `GET /api/state` | 同上 | 状态 + 流量 JSON；`?force=1` 跳过 12 秒缓存；返回 `switching` 表示切换进行中 |
| `POST /api/power` | 同上 | `{"node":"tw"\|"jp"\|"sg"\|"off"}`，滚动切换 / 全关 |
| `GET /sub/<SUB_TOKEN>` | 路径 token | 订阅，base64；`?target=clash` 出 Clash YAML |
| `POST /api/report` | `Bearer <REPORT_TOKEN>` | 节点上报流量 `{"node","month","bytes"}`，按月取最大值 |
| `POST /api/ready` | `Bearer <REPORT_TOKEN>` | 节点开机完成回报，切换编排据此收尾 |
| `GET /api/node/config?node=` | `Bearer <REPORT_TOKEN>` | 节点取自己该用的 `{gen,uuid,sid,pbk,sni}`（有 pending 就返回 pending） |
| `POST /api/node/ack` | `Bearer <REPORT_TOKEN>` | 节点应用后回报公钥 `{node,gen,pbk}`；代次匹配才提交，否则 409 |
| `GET/POST /api/rotate` | `k` 参数或 cookie | 轮换：`?node=tw` / `?node=all`，给匹配的节点排新代次 |
| `POST /api/secret` | `k` 参数或 cookie | `{"kind":"duck","token":…}` 或 `{"kind":"gcp","key":"<SA JSON>"}`，加密写 KV |
| `GET /api/dns` | `k` 参数或 cookie | 立刻按 GCP 实际 IP 强刷一次 DuckDNS（cron 每小时也会强刷一次，平时只在 IP 变化时写） |
| `GET /agent.sh` | 无 | 节点侧代理安装脚本（不含密钥，token 从实例 metadata 读） |
| `GET /healthz` | 无 | 健康检查 |

订阅响应带 `subscription-userinfo` 头（`download/total/expire`）。

## 切换编排

```
POST /api/power {node:"jp"}
  ├─ KV want = {node:"jp", since, done:0}
  └─ 立即 start jp（不动 tw）
       ├─ jp 开机脚本跑完 → POST /api/ready → KV ready:jp = now
       └─ reconcile：jp RUNNING 且 ready ≥ since → stop tw → want.done
```

- `reconcile` 三条触发路径：cron（每分钟）、`/api/state`（面板轮询时顺带推一把）、`POST /api/reconcile`（手动）。
- 目标机 150 秒内没回报就绪，按超时兜底收尾，避免旧机一直计费。
- 目标机已经 RUNNING 时直接收尾，不需要等。

## 组件

```
浏览器 ──▶ <你的域名> (Worker)
                │  ├─ KV: traffic:YYYY-MM / want / ready:<node>
                │  ├─ Compute API (SA JWT) → start/stop 三台 VM
                │  ├─ cron * * * * * → reconcile
                │  └─ /sub/<token> → 客户端订阅
节点 VM ──▶ /api/report（5 分钟）+ /api/node/config（60 秒）+ /api/node/ack + /api/ready
cron ─────▶ reconcile（收尾切换）+ dnsSync（DuckDNS 跟 GCP 实际 IP）
```

- `wrangler.example.toml`：配置模板（KV 绑定 `STATE`、`GCP_PROJECT`、`QUOTA_GIB`、cron、可选自定义域）；真实 `wrangler.toml` 由 `render-wrangler.py` 生成，**不入库**
- `src/index.js`：路由、订阅生成、流量存取、切换编排
- `src/gcp.js`：服务账号 JWT（RS256，WebCrypto）→ OAuth token → Compute API
- `src/ui.js`：面板 HTML（内联 CSS/JS，无外部依赖）
- `src/agent.sh` + `src/agent.js`：`/agent.sh` 下发到节点的代理（流量上报 + 凭据同步），以 Text 模块打进 Worker
- `src/secretstore.js`：AES-256-GCM 加密密钥库（分区存 nodes / gcp / duck）

## 密钥

| 名称 | 用途 |
|---|---|
| `MASTER_KEY` | AES-256-GCM 主密钥（32 字节，base64 或 hex）。**唯一的密钥类 secret** |
| `DASH_KEY` | 面板访问口令 |
| `SUB_TOKEN` | 订阅路径 token |
| `REPORT_TOKEN` | 上报 / 取凭据 / 回报公钥的鉴权；同时写进三台实例的 `report-token` metadata |
| `VLESS_*` / `GCP_SA_*` / `DUCK_TOKEN` | 只作首次迁移的种子，密钥库建好后就可以删 |

KV 里的结构（每条都是密文，读不回来）：

```
sec:nodes:v1 → {nodes:{tw:{uuid,sid,pbk,gen,keyGen,updatedAt,next?}}, events:[]}
sec:gcp:v1   → {email, key}
sec:duck:v1  → {token}
```

分三条而不是一条，是因为 KV 没有 CAS：轮换写 nodes、面板写 duck 时互不覆盖。

**轮换**（推荐用面板底部「密钥库与轮换」，或直接打链接）：

```bash
curl "https://<面板>/api/rotate?k=<DASH_KEY>&node=all"   # 或 node=tw
```

节点 60 秒内取到新代次 → 本地 `sing-box generate reality-keypair` → 写配置重启 → POST 公钥 → Worker 提交 → 订阅切换。**订阅地址不变，客户端刷新一次订阅即可。** 返回 409 说明节点还在旧代次，等下一轮自动重试。

`MASTER_KEY` 换掉会解不开旧库（面板会显示「密钥库解不开」）。这时给所有节点排一次轮换，节点会用新密钥对和公钥把库重建出来（`gen` 从 1 重新计）。

部署后的服务账号与 DuckDNS token 都可以在面板里填，不必再用 secret。

## 部署

真实的 `wrangler.toml` **不进仓库**——里面有 Cloudflare 账号 ID、KV 命名空间 ID 和你的域名。仓库里只有模板 `wrangler.example.toml`。

```bash
cd worker
cp wrangler.example.toml wrangler.toml     # 把 <尖括号> 占位符换成自己的
npx wrangler@latest deploy
```

手上不想存这些 ID 也行，用生成器从环境变量拼出来：

```bash
CF_ACCOUNT_ID=<账号> KV_ID=<KV> GCP_PROJECT=<项目> \
  NODES_JSON='[{"id":"tw",...,"host":"gcp-tw.example.com",...}]' \
  python3 render-wrangler.py            # 写出 wrangler.toml
npx wrangler@latest deploy
```

KV 要先建一次（只用一次）：

```bash
npx wrangler kv namespace create STATE   # 输出里的 id 填进 kv_namespaces[0].id
```

部署后写 secret（`MASTER_KEY` 必填，其余按需）：

```bash
npx wrangler secret put MASTER_KEY       # openssl rand -base64 32
npx wrangler secret put DASH_KEY         # 面板口令
npx wrangler secret put SUB_TOKEN        # 订阅路径 token
npx wrangler secret put REPORT_TOKEN     # 与实例 metadata 的 report-token 一致
```

**走 GitHub Actions 也可以**：`.github/workflows/deploy-worker.yml` 手动触发，配置从仓库 secret / variable 读——`CLOUDFLARE_API_TOKEN`、`CF_ACCOUNT_ID`、`KV_ID`（secrets）+ `GCP_PROJECT`、`PANEL_HOST`、`NODES_JSON`（variables）。这样 fork 的人不需要把任何 ID 提交进仓库。

## 节点侧

`startup-script.sh` 第 5、6 段会自动执行：

```bash
curl -fsSL https://gcp.example.com/agent.sh | bash   # 流量上报器
# 末尾读 report-token metadata → POST /api/ready
```

手工装/重装（任意节点）：

```bash
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap \
  --command="curl -fsSL https://gcp.example.com/agent.sh | sudo bash"
```

上报逻辑：读 `/sys/class/net/<if>/statistics/tx_bytes`，用 `/var/lib/proxy-agent/counter`（`月 累计 上次读数`）处理重启归零，跨月清零；上报间隔约 5 分钟（省 KV 写入），凭据同步仍是 60 秒。Worker 按月存 `traffic:2026-11`，只接受更大的值，节点重装不会把数字打回去。

## 已知取舍

- 统计的是网卡出向字节，含系统更新、DNS、上报本身（每月几十 MB 量级）；GCP 账单里的「Network Standard Data Transfer Out」才是权威值。
- 免费额度在面板/订阅里按**地区各 200 GB（合计 600 GB）**计量；GCP 官方措辞是账号级合计，见上面「口径说明」。
- 订阅里始终有 6 条，**关机的地区也在**——选中一台没开的机器会连不上，需要先在面板点「切换到这里」。这是「订阅永不需要重导入」的代价：VLESS 是客户端直连 VM，没有常驻入口能在连接那一刻把机器唤醒。
- 切换时两台重叠约 1–2 分钟，多花不到 ¥0.05。
- `?all=1` 已废弃（现在本来就是全部），老客户端带着也不影响。

## 调试

`/api/state` 里的 `cron` 字段：`last` 是最近一次 cron 执行时间，`err` 是最近一次编排异常（正常为空串）。
