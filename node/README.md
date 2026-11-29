# GCP 三地代理节点（日本 / 台湾 / 新加坡）

按 X 上 @0xtutututu 那套「$10 赠金 + 三地区冷备 + sing-box Reality」方案落地，2026-11-29 在本人 GCP 账号里实测完成。

- 项目：`your-gcp-project-id`（结算币种 SGD）
- 当前状态：**台湾开机对外服务，东京 / 新加坡已建好并关机冷备**

## 1. 实测验证结论（对推文的核对）

| 推文说法 | 实测结果 |
|---|---|
| Google AI Pro 每月 $10 Google Cloud 赠金 | ✅ 成立。属 Google Developer Program 权益，需在 AI Studio / 开发者计划页面领到某个结算账号；每月 $10，12 个月有效期 |
| f1-micro 可用、适合跑代理 | ✅ `f1-micro`（1 vCPU 共享核 / 0.6GB）在 asia-east1 / asia-northeast1 / asia-southeast1 全部可选 |
| 三台各 10GB pd-standard | ✅ 单价（GiB·月）：台湾 $0.04、东京 $0.052、新加坡 $0.044 → 10GB 约 $0.40 / $0.52 / $0.44 |
| 关机只收磁盘费、临时公网 IP 释放不计费 | ✅ 关机后 CPU/内存不计费，临时外部 IP 回收，仅剩磁盘保管费 |
| 活跃外部 IPv4 每月约 $3.65 | ✅ $0.005/h × 730h ≈ $3.65（运行中才收） |
| Standard 层级每地区 200GB 免费出网 | ⚠️ 部分成立。SKU 确实是分区域的（`Network Standard Data Transfer Out to Internet from Taiwan`），每个区域 SKU 前 200 GiB 不计费，之后台湾 $0.11/GiB；但官方定价页的措辞是「每月前 200 GiB 免费（所有区域的每个账号）」，**别把它当 600GB/月 的硬额度**。只开一台时只有该地区的 200 GiB 有效 |
| 自费 < ¥2/月 | ⚠️ 只在「三台不全开、且流量不超 200GiB」时成立，见下方成本测算 |
| Standard 层级延迟可接受 | ⚠️ 有争议。评论区有人说 Standard 走公网绕路延迟高；本次实测从国内到台湾 TTFB 约 0.65–0.68s，YouTube/Google/OpenAI 均 200，日常可用，但比 Premium 慢 |

## 2. 已部署的实例

| 名称 | 区域 | 机型 | 磁盘 | 状态 | 当前公网 IP |
|---|---|---|---|---|---|
| `gcp-tw-proxy` | asia-east1-b（台湾彰化） | f1-micro | 10GB pd-standard | **RUNNING** | 开机后动态分配 |
| `gcp-jp-proxy` | asia-northeast1-b（东京） | f1-micro | 10GB pd-standard | TERMINATED | 启动后重新分配 |
| `gcp-sg-proxy` | asia-southeast1-b（新加坡） | f1-micro | 10GB pd-standard | TERMINATED | 启动后重新分配 |

三台各自有一套凭据（UUID / short_id / Reality 密钥对互不相同），客户端只认订阅，不用关心：

- 协议：VLESS + XTLS Vision + REALITY（伪装 `www.apple.com`），端口 443
- 凭据由面板下发、密钥对在节点本地生成，见第 6 节「凭据放在哪」
- 系统：Debian 12，已开 BBR（fq + bbr），sing-box 1.14.6，`systemctl enable` 开机自启

防火墙：公网只放行 tcp:443；SSH 只允许 IAP 隧道（35.235.240.0/20），默认的 22/3389 全网放行规则已删除。
登机器：`gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap`

## 3. 成本测算（按 Cloud Billing Catalog 官方 SKU 单价，未计赠金）

只开台湾：

| 项 | 计算 | 月费 |
|---|---|---|
| f1-micro 计算 | $0.009/h × 730h | $6.57（满月持续使用折扣后约 $4.6–5.3） |
| 10GB pd-standard | $0.04/GiB·月 | $0.40 |
| 外部 IPv4 | $0.005/h × 730h | $3.65 |
| 东京磁盘（关机） | $0.052 × 10 | $0.52 |
| 新加坡磁盘（关机） | $0.044 × 10 | $0.44 |
| **合计** | | **约 $9.9–10.6** |

$10 赠金覆盖后自费 ≈ $0–1/月。超出部分主要来自两个风险：出网流量超 200GiB（$0.11/GiB），或者忘记关机导致三台同时跑（多 $7/月左右的算力+IP）。

已建两条预算告警（按结算账号发邮件）：
- `gcp-proxy monthly (gross)`：SGD 14，50%/80%/100% 触发（按不含赠金的原始消耗）
- `gcp-proxy monthly (net alert)`：SGD 2，50%/100% 触发（含赠金后的净支出）

## 4. 日常使用

```bash
cd ~/WorkBuddy/gcp-proxy-stack/node
./node.sh status     # 看三台状态
./node.sh tw         # 只开台湾（自动关另两台），并输出新链接 + 二维码
./node.sh jp         # 切东京
./node.sh sg         # 切新加坡
./node.sh off        # 全部关机（只留磁盘费）
```

每次开关机公网 IP 会变，但客户端用的是 DuckDNS 固定域名，**不用重扫码**。`node.sh` 会等 DNS 同步后再提示。
节点链接、订阅地址、二维码都在面板里（每张卡片有「复制链接」，页头有订阅地址和「导入 Shadowrocket」），不再本地生成
—— 因为凭据现在由 Worker 管，本地不再持有可拼链接的私钥/公钥组合。

## 5. DuckDNS 固定域名（由 Worker 维护）

三条子域都在 DuckDNS 上，但**更新动作搬到了 Worker**：cron 每分钟读一次 GCP 上实例的实际公网 IP，和上次同步的值不一样才调 DuckDNS 更新接口。token 加密存在 Worker 的 KV 里（面板「密钥库」里可以改），节点上不再有 `ddns.service`，实例 metadata 里也没有 token。

| 子域 | 对应节点 |
|---|---|
| `gcp-tw.duckdns.org` | 台湾 |
| `gcp-jp.duckdns.org` | 东京 |
| `gcp-sg.duckdns.org` | 新加坡 |

实际名字由 `DDNS_PREFIX` 决定（如 `my-gcp` → `my-gcp-tw.duckdns.org`），上表按前缀为空时的默认写法。

换域名 / 强刷记录：改 `NODES_JSON` 里的 `host`，token 填在面板；要立刻纠正记录就 `curl "<面板>/api/dns?k=<DASH_KEY>"`（cron 平时只在 IP 变化时写，每小时也会强刷一次防上游被改坏）。DuckDNS **没有 token 重置接口**（账号级），所以要彻底隔离只能换账号，或者把这套搬到 Cloudflare DNS（加个 `Zone.DNS:Edit` 的 scoped token，在 `dnsSync` 里改成调 CF API 就行）。

## 6. 维护备注

- 初始化脚本：`startup-script.template.sh` 是模板，`./render.sh` 只替换面板地址生成 `startup-script.sh`（生成物不入库）。**脚本里没有任何密钥**，开机时向面板取 UUID/short_id。
- 第 3 段从 `<面板>/agent.sh` 拉节点代理，装成 `proxy-agent.timer`（60 秒一次）：流量约每 5 分钟上报一次，同时比对凭据代次，变了就本地重生密钥对、写配置、重启 sing-box，再把公钥报回去。
- 换凭据不用改开机脚本了：面板点「轮换」，或 `curl "<面板>/api/rotate?k=<DASH_KEY>&node=all"`。节点 60 秒内生效，订阅自动切。
- 自检：`gcloud compute ssh <inst> --zone=<zone> --tunnel-through-iap --command="sudo bash -s" < test-node.sh`（从节点本地配置读凭据，跑一遍端到端）。

### 凭据放在哪

| 值 | 位置 |
|---|---|
| AES-256-GCM 主密钥 | Worker secret `MASTER_KEY`；本地 `config.sh` 里有一份（gitignore） |
| 各节点 UUID / short_id / Reality 公钥 | KV 里的加密密钥库（分区：nodes / gcp / duck） |
| Reality 私钥 | 只在节点 `/etc/sing-box/reality.key`（600），Worker 拿不到 |
| GCP 服务账号 | 面板里粘贴 → 加密进 KV |
| DuckDNS token | 面板里粘贴 → 加密进 KV |

`config.sh` 丢了不影响线上：它现在只有 `MASTER_KEY` 和面板地址。要重建节点，写 `startup-script` + `report-token` metadata 开机即可，节点会自己领一套新凭据。

第一次部署：`cp config.example.sh config.sh` 填 `PANEL_URL` → `./render.sh`。

## 7. 网页控制台（Cloudflare Worker）

日常切换和流量监控走面板，不用再开终端：

- 地址：<https://gcp.example.com/>（首次 `?k=<DASH_KEY>` 进入，之后 cookie 记住 30 天）
- 订阅：`https://gcp.example.com/sub/<SUB_TOKEN>`，固定 6 个入口——三个地区各有「固定名」和「剩余流量名」两条，指向同一台机器。**换地区不用重新导入订阅**，客户端里选中对应节点即可；`?target=clash` 出 Clash YAML
- 流量：节点上 `proxy-agent.timer` 每 5 分钟把本月累计出向字节 POST 给 Worker（`/api/report`），面板显示三地合计已用 / 剩余，以及每个地区各自的 200 GB 额度；订阅里的名称带该地区剩余额度
- 密钥：面板底部「密钥库与轮换」，能看到每个区的凭据代次、一键轮换、复制轮换链接，也能把 GCP 服务账号 / DuckDNS token 加密写进 KV
- 切换：面板点「切换到这里」是**滚动切换**——先拉起目标机，等它开机脚本跑完回报 `/api/ready`，再关旧机，两台重叠 1–2 分钟，切换期间客户端不断线。编排由 cron（每分钟）+ 面板轮询 + `/api/reconcile` 三路驱动，目标机 150 秒未就绪则超时兜底收尾

源码与部署说明：`../worker/`（`README.md` 里有路由表、密钥清单、轮换方法）。
服务账号只绑自定义角色 `proxyPowerSwitch`（`compute.instances.get|start|stop`），没有删除/改配置权限。

`node.sh` 仍然可用（本地 gcloud 直连），与面板互不冲突，只是两边同时操作会互相覆盖开关机决策——**以面板为准**。

