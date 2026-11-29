# GCP 三地代理节点（日本 / 台湾 / 新加坡）

按 X 上 @0xtutututu 那套「$10 赠金 + 三地区冷备 + sing-box Reality」方案落地，2026-11-29 在本人 GCP 账号里实测完成。

- 项目：`<gcp-project-id>`（结算币种 SGD）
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

三台共用同一套凭据，切换节点不用改客户端参数：

- 协议：VLESS + XTLS Vision + REALITY（伪装 `www.apple.com`），端口 443
- UUID / Reality 密钥对 / shortId：在 `config.sh` 里（gitignore），见第 6 节「凭据放在哪」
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
cd ~/WorkBuddy/oracle-cloud/gcp-proxy
./node.sh status     # 看三台状态
./node.sh tw         # 只开台湾（自动关另两台），并输出新链接 + 二维码
./node.sh jp         # 切东京
./node.sh sg         # 切新加坡
./node.sh off        # 全部关机（只留磁盘费）
```

每次开关机公网 IP 会变，但客户端用的是 DuckDNS 固定域名，**不用重扫码**。`node.sh` 会在开机后自动等 DNS 同步再输出链接。
当前节点链接由 `make-link.py` 现场生成（凭据从 `config.sh` 读），形状是：

```
vless://<UUID>@gcp-tw.duckdns.org:443?encryption=none&flow=xtls-rprx-vision
  &security=reality&sni=www.apple.com&fp=chrome&pbk=<PBK>&sid=<SHORT_ID>
  &type=tcp&headerType=none#GCP-TW-Taipei
```

二维码也一起生成（`GCP-TW-Taipei.png`），这两个产物都**不入库**——里面就是能直接连上的凭据。

## 5. DuckDNS 固定域名（已配置完成）

账号用 Google 登录（本人邮箱）。token 不写入仓库，存在 1Password 里（条目 `DuckDNS`）；配置时通过实例 metadata 下发：

```bash
gcloud compute instances add-metadata gcp-tw-proxy --zone=asia-east1-b \
  --metadata=ddns-domain=my-gcp-tw,ddns-token=<TOKEN>
```

三个子域：

| 子域 | 对应节点 | 解析状态 |
|---|---|---|
| `gcp-tw.duckdns.org` | 台湾 | 开机时写入当前公网 IP |
| `gcp-jp.duckdns.org` | 东京 | 开机时自动写入；关机后保留上次 IP（面板订阅会跳过关机节点） |
| `gcp-sg.duckdns.org` | 新加坡 | 同上 |

实现方式：三台实例的 metadata 里写了 `ddns-domain` / `ddns-token`，`startup-script` 在每次开机时创建 `ddns.service`，读取实例元数据里的公网 IP 后调 DuckDNS 接口更新 A 记录（日志 `/var/log/ddns-update.log`）。

已验证：手动把 `my-gcp-tw` 的记录改成 `1.1.1.1`，在节点上 `systemctl start ddns.service`，4 秒后解析被改回当前公网 IP；客户端用域名连接实测出口仍在台北。

换域名 / 换 token：改实例 metadata 后重启，或直接 `gcloud compute instances add-metadata ... --metadata=ddns-domain=xx,ddns-token=yy`。

注意 DuckDNS **没有 token 重置接口**——token 是账号级的，泄漏了只能换账号（子域要重新注册）或者换一家 DDNS。真要彻底隔离，可以把三条 A 记录搬到 Cloudflare DNS（本仓库已有域名和 Worker，加个 `Zone.DNS:Edit` 的 scoped token 让 Worker 在切区时顺手 upsert 记录即可，节点上就不用跑 ddns.service 了）。

## 6. 维护备注

- 初始化脚本：`startup-script.template.sh` 是模板，`./render.sh` 把 `config.sh` 里的凭据填进去生成 `startup-script.sh`（生成物不入库）。脚本幂等，开机自动跑，日志 `/var/log/proxy-setup.log`；第 5 段会从 `https://gcp.example.com/agent.sh` 拉流量上报器并装成 `proxy-traffic.timer`
- 换 UUID / Reality 密钥：改 `config.sh` → `./render.sh` → `add-metadata` 三台的 startup-script → 重启
- `make-link.py`：默认输出三个固定域名的链接 + 二维码（`GCP-TW-Taipei.png` 等）；`python3 make-link.py TW=1.2.3.4` 可按 IP 生成临时链接

### 凭据放在哪

| 值 | 位置 |
|---|---|
| `UUID` / `PRIV_KEY` / `PBK` / `SHORT_ID` / `SNI` | `gcp-proxy/config.sh`（gitignore）+ GitHub 仓库 Secrets（同名变量） |
| `DUCK_TOKEN` | 同上；运行时只在实例 metadata `ddns-token` |
| Worker 用的节点凭据 | Cloudflare Worker secret：`VLESS_UUID` / `VLESS_PBK` / `VLESS_SID`（`VLESS_SNI` 是 vars） |

`config.sh` 丢了不用重配节点：跑仓库里的 `render-node-scripts` workflow，用 Secrets 重新渲染脚本并下载即可（Secret 值本身读不回来）；节点上 `/etc/sing-box/config.json` 里也有完整私钥。

第一次部署：`cp config.example.sh config.sh` 填值 → `./render.sh`。
- sing-box 版本：1.14.6（GitHub release 的 .deb）
- 节点自带 `curl` 出网测试方法（在服务器上验证 Reality 是否正常）：

```bash
sing-box check -c /etc/sing-box/config.json
systemctl status sing-box
```

## 7. 网页控制台（Cloudflare Worker）

日常切换和流量监控走面板，不用再开终端：

- 地址：<https://gcp.example.com/>（首次 `?k=<DASH_KEY>` 进入，之后 cookie 记住 30 天）
- 订阅：`https://gcp.example.com/sub/<SUB_TOKEN>`，固定 6 个入口——三个地区各有「固定名」和「剩余流量名」两条，指向同一台机器。**换地区不用重新导入订阅**，客户端里选中对应节点即可；`?target=clash` 出 Clash YAML
- 流量：节点上 `proxy-traffic.timer` 每 5 分钟把本月累计出向字节 POST 给 Worker（`/api/report`），面板显示三地合计已用 / 剩余，以及每个地区各自的 200 GB 额度；订阅里的名称带该地区剩余额度
- 切换：面板点「切换到这里」是**滚动切换**——先拉起目标机，等它开机脚本跑完回报 `/api/ready`，再关旧机，两台重叠 1–2 分钟，切换期间客户端不断线。编排由 cron（每分钟）+ 面板轮询 + `/api/reconcile` 三路驱动，目标机 150 秒未就绪则超时兜底收尾

源码与部署说明：`../cf-proxy-worker/`（`README.md` 里有路由表、密钥清单、轮换方法）。
服务账号只绑自定义角色 `proxyPowerSwitch`（`compute.instances.get|start|stop`），没有删除/改配置权限。

`node.sh` 仍然可用（本地 gcloud 直连），与面板互不冲突，只是两边同时操作会互相覆盖开关机决策——**以面板为准**。

