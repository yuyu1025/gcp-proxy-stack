# 控制面说明（Cloudflare Worker）

Cloudflare Worker 控制台，将多台 GCP 代理节点封装为统一的「订阅下发 + 滚动切区 + 流量监控 + 加密密钥库 + DuckDNS 维护」服务。完整部署与架构见根目录 [README.md](../README.md)。

## 模块结构

| 文件 | 职责 |
|---|---|
| `src/index.js` | HTTP 路由、订阅生成（Base64 / Clash YAML）、按节点分区的流量存取、滚动切换编排、DuckDNS 同步 |
| `src/secretstore.js` | AES-256-GCM 加密密钥库（`nodes` / `gcp` / `duck` 分区独立加密与解密，支持首次自动建库与主密钥更换后重建） |
| `src/gcp.js` | GCP 服务账号 RS256 JWT（WebCrypto）→ OAuth Token → Compute Engine API（`get` / `start` / `stop`） |
| `src/ui.js` | 控制台页面与登录页（内联 CSS/JS，无外部依赖，动态刷新节点、密钥代次与异常告警） |
| `src/agent.sh` + `src/agent.js` | 节点侧代理安装脚本（以 Text 模块打包进 Worker，`/agent.sh` 自动注入当前面板 Origin） |
| `wrangler.example.toml` | Wrangler 配置模板；真实 `wrangler.toml` 不入库 |
| `render-wrangler.py` | 从环境变量生成 `wrangler.toml`（供 `setup.sh` 与 GitHub Actions 共用） |
| `watch.py` | 切换编排观察脚本：`PANEL_BASE=... DASH_KEY=... python3 watch.py jp 20` |

## 路由表

| 路径 | 认证 | 说明 |
|---|---|---|
| `GET /` | `?k=` 或 `pk` Cookie | 控制台页面（首次带 `?k=` 写入 30 天 `HttpOnly; Secure; SameSite=Lax` Cookie） |
| `GET /api/state` | `?k=` 或 `pk` Cookie | 节点状态 + 流量 + 密钥库元数据；`?force=1` 跳过 12 秒状态缓存 |
| `POST /api/power` | `?k=` 或 `pk` Cookie | `{"node":"tw"\|"jp"\|"sg"\|"off"}`，滚动切换或全关 |
| `POST /api/reconcile` | `?k=` 或 `pk` Cookie | 手动触发一次滚动切换收尾编排 |
| `POST /api/rotate` | `?k=` 或 `pk` Cookie | 排入密钥轮换 `{"nodes":["tw"]}` 或 `"all"`；若更换 `MASTER_KEY` 导致旧库不可解，会直接重建 `nodes` 分区 |
| `GET /api/rotate` | **仅显式 `?k=`**（防 CSRF） | 快捷轮换链接：`?k=<DASH_KEY>&node=all` 或 `node=tw` |
| `POST /api/dns` | `?k=` 或 `pk` Cookie | 立即按 GCP 实际公网 IP 强刷 DuckDNS |
| `GET /api/dns` | **仅显式 `?k=`**（防 CSRF） | 快捷强刷 DNS 链接：`?k=<DASH_KEY>` |
| `POST /api/secret` | `?k=` 或 `pk` Cookie | `{"kind":"duck","token":...}` 或 `{"kind":"gcp","key":"<SA JSON>"}`，加密写入 KV |
| `GET /sub/<SUB_TOKEN>` | 路径 Token | 订阅（Base64）；`?target=clash` 或 Clash UA 返回 Clash YAML；带 `subscription-userinfo` 头 |
| `POST /api/report` | `Bearer <REPORT_TOKEN>` | 节点上报流量 `{"node","month","bytes"}`，按 `traffic:YYYY-MM:<node>` 独立存储并取最大值 |
| `POST /api/ready` | `Bearer <REPORT_TOKEN>` | 节点开机且 `sing-box` 就绪后回报，驱动滚动切换收尾 |
| `GET /api/node/config?node=` | `Bearer <REPORT_TOKEN>` | 节点拉取目标凭据 `{gen,uuid,sid,pbk,pending,sni,panel}` |
| `POST /api/node/ack` | `Bearer <REPORT_TOKEN>` | 节点应用新凭据并回报公钥 `{node,gen,pbk}`（校验 `pbk` 非空合法，代次不匹配返回 409） |
| `GET /agent.sh` | 无 | 节点代理安装脚本（自动注入面板地址，不含任何密钥） |
| `GET /healthz` | 无 | 健康检查 |

## 滚动切换编排

```text
POST /api/power {"node":"jp"}
  ├─ 目标机已 RUNNING → want.ready = true → 立即 reconcile 关旧机
  └─ 目标机未 RUNNING → want = {node:"jp", since, done:0, ready:false}
       ├─ 若未处于启动中则 start jp（保持旧机继续服务）
       ├─ jp 开机脚本就绪 → POST /api/ready → KV ready:jp = now
       └─ reconcile：jp RUNNING 且 (ready ≥ since 或超时 150s) → stop 旧机 → want.done
```

`reconcile` 由三路触发：Cron（每分钟）、面板轮询 `/api/state` 时 `ctx.waitUntil`、手动 `POST /api/reconcile`。

## 密钥与 KV 结构

| Worker Secret | 说明 |
|---|---|
| `MASTER_KEY` | AES-256-GCM 主密钥（32 字节 Base64 或 64 位 Hex），**必填** |
| `DASH_KEY` | 面板访问口令 |
| `SUB_TOKEN` | 订阅路径 Token |
| `REPORT_TOKEN` | 节点侧接口（`/api/report`、`/api/ready`、`/api/node/*`）的 Bearer 鉴权 |
| `GCP_SA_*` / `DUCK_TOKEN` / `VLESS_*` | 可选首次迁移种子；入库后均可在面板维护并加密存 KV |

KV（`STATE`）主要键名：

```text
sec:nodes:v1           → 密文 {nodes:{tw:{uuid,sid,pbk,gen,keyGen,updatedAt,next?}}, events:[]}
sec:gcp:v1             → 密文 {email, key}
sec:duck:v1            → 密文 {token}
traffic:YYYY-MM:<node> → {b, ts}（按节点独立存储，消除多节点并发上报写覆盖）
want / ready:<node>    → 滚动切换编排状态
dns:<node> / dnsAt:<node> / cron:last / cron:err
```

**更换 `MASTER_KEY` 恢复流程**：
1. 执行 `openssl rand -base64 32 | npx wrangler secret put MASTER_KEY`。
2. 面板会显示「密钥库解不开」告警；点击「全部节点排入轮换」（或调用 `/api/rotate?k=<DASH_KEY>&node=all`），Worker 会用新主密钥重建 `sec:nodes:v1`。
3. 节点在 60 秒内检测到新 UUID/SID，本地重生密钥对并回报公钥，订阅自动恢复；随后在面板重新粘贴 GCP 服务账号与 DuckDNS Token 即可。

## 部署

```bash
cd worker
npx wrangler kv namespace create STATE     # 仅首次需要，记录输出的 namespace id
cp wrangler.example.toml wrangler.toml     # 填入 account_id、KV id、GCP_PROJECT、NODES_JSON
npx wrangler@latest deploy

# 首次 deploy 之后写入 secrets
openssl rand -base64 32 | npx wrangler secret put MASTER_KEY
npx wrangler secret put DASH_KEY
npx wrangler secret put SUB_TOKEN
npx wrangler secret put REPORT_TOKEN
```

也可以通过环境变量生成配置（或走 `.github/workflows/deploy-worker.yml`）：

```bash
CF_ACCOUNT_ID="<账号>" KV_ID="<KV>" GCP_PROJECT="<项目>" \
  NODES_JSON='[{"id":"tw","name":"台湾 · 台北","cn":"台湾","fixed":"台湾-台北","flag":"TW","region":"asia-east1","zone":"asia-east1-b","instance":"gcp-tw-proxy","host":"my-gcp-tw.duckdns.org"}]' \
  python3 render-wrangler.py
npx wrangler@latest deploy
```

## 节点侧安装与排障

`startup-script.sh` 第 3、4 段会自动安装节点代理并回报 `/api/ready`。如需在任意节点手动安装或重装（`/agent.sh` 已自动注入面板地址，也可显式传参覆盖）：

```bash
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap \
  --command="curl -fsSL https://gcp.example.com/agent.sh | sudo bash"
```

调试 Cron 状态：查看 `GET /api/state?k=<DASH_KEY>&force=1` 中的 `cron.last`（最近执行时间戳）和 `cron.err`（正常为空字符串）。
