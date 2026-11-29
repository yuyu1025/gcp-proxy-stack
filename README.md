# GCP 三地代理节点 + Cloudflare Worker 控制台

用 Google Cloud 的三台 `f1-micro`（台湾 / 东京 / 新加坡）跑 sing-box，外面套一个 Cloudflare Worker 做订阅下发、流量统计和一键开关机。

设计目标是「一个订阅地址、六个入口、换区不用重新导入」：三个地区各有两条节点（固定名 + 带本区剩余流量的名字），切换地区时先在面板点一下，新机器就绪后再关旧机器，切换期间两台同时在跑。

```
                        ┌──────────────────────────────┐
   手机 / 电脑  ───────▶│ Cloudflare Worker            │
   (订阅 + 面板)        │ gcp.example.com          │
                        │  ├ /            控制台页面    │
                        │  ├ /sub/<token> 订阅（6 条）  │
                        │  ├ /api/power   开关机       │
                        │  └ /api/report  流量上报      │
                        └──────────┬───────────────────┘
                                   │ Compute API（服务账号，仅 start/stop/get）
              ┌────────────────────┼────────────────────┐
              ▼                    ▼                    ▼
      gcp-tw-proxy          gcp-jp-proxy         gcp-sg-proxy
      asia-east1-b          asia-northeast1-b    asia-southeast1-b
      f1-micro              f1-micro             f1-micro
      sing-box + Reality    sing-box + Reality   sing-box + Reality
              │                    │                    │
              └──── DuckDNS 动态解析（开机自动更新 A 记录）────┘
```

## 目录

| 路径 | 内容 |
|---|---|
| `gcp-proxy/` | 节点侧：开机脚本模板（sing-box + Reality + BBR + DuckDNS + 流量上报器）、链接/二维码生成、本地开关机脚本 |
| `cf-proxy-worker/` | Cloudflare Worker：面板 UI、订阅生成、流量聚合、滚动切换编排 |

**凭据不在仓库里。** 节点凭据存在 `gcp-proxy/config.sh`（gitignore）+ GitHub 仓库 Secrets；Worker 侧走 Cloudflare secret。模板里的 `__UUID__` 这类占位符由 `render.sh` 替换成真值，生成物同样不入库。

两边的详细文档各自在目录内的 `README.md`，这里只讲整体。

## 快速开始

### 1. 节点（GCP）

```bash
cd gcp-proxy
cp config.example.sh config.sh   # 填 UUID / Reality 密钥对 / ShortId
./render.sh                      # 生成 startup-script.sh 与 test-node.sh（不入库）

gcloud compute instances create gcp-tw-proxy \
  --zone=asia-east1-b --machine-type=f1-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=10GB --boot-disk-type=pd-standard \
  --network-interface=network-tier=STANDARD,subnet=default \
  --tags=proxy-443 \
  --metadata-from-file=startup-script=startup-script.sh,ddns-domain=my-gcp-tw,ddns-token=<TOKEN>
```

开机脚本是幂等的：装 sing-box、写 Reality 配置、开 BBR、建 `ddns.service`、装 `proxy-traffic.timer`。日志在 `/var/log/proxy-setup.log`，看到 `BOOTSTRAP_DONE` 就是跑完了。

`node.sh tw|jp|sg|off` 是本地版的开关机（不用面板时可用），会顺手把 DuckDNS 和二维码更新掉。

### 2. 控制台（Cloudflare）

```bash
cd cf-proxy-worker
npx wrangler deploy
npx wrangler secret put DASH_KEY      # 面板访问口令
npx wrangler secret put SUB_TOKEN     # 订阅路径 token
npx wrangler secret put REPORT_TOKEN  # 节点上报 / 就绪回报 token
npx wrangler secret put GCP_SA_EMAIL  # 服务账号邮箱
npx wrangler secret put GCP_SA_KEY    # 服务账号私钥（PEM）
npx wrangler secret put VLESS_UUID    # 节点凭据，拼订阅用
npx wrangler secret put VLESS_PBK
npx wrangler secret put VLESS_SID
```

访问 `https://<你的域名>/?k=<DASH_KEY>`，会写 30 天 cookie，之后直接开根域名就行。

## 关键设计

**订阅固定 6 条，永不重导入。** 每个地区两条指向同一台机器、同一套 UUID/Reality 参数，只有显示名不同：

```
台湾-台北          ← 固定名，代理链/分流规则引用这个，不会变
台湾-剩余 199.9GB  ← 只减台湾自己的用量，客户端里一眼看到余量
日本-东京 / 日本-剩余 …
新加坡  / 新加坡-剩余 …
```

**滚动切换，不断线。** 点「切换到这里」后：先 start 目标机 → 目标机开机脚本末尾 POST `/api/ready` → 收到回报才 stop 旧机；150 秒没收到就超时兜底，避免旧机白烧钱。收尾有三条触发路径（cron 每分钟、面板轮询时 `waitUntil`、手动 `/api/reconcile`），点完关掉页面也会自己完成。

**流量按地区计量。** 节点每 5 分钟读网卡 `tx_bytes`（用 `/var/lib/proxy-traffic/counter` 处理重启归零和跨月），POST 给 Worker 按月存最大值。面板/订阅按「每区 200 GB、合计 600 GB」展示——这是产品口径，GCP 官方把 Standard 层级这项写作账号级合计，两者不完全一致，超出部分约 $0.11/GB。

**权限最小化。** Worker 用一个专用服务账号，只绑自定义角色 `proxyPowerSwitch`（`compute.instances.get|start|stop`），没有删除/改配置/动磁盘的能力；私钥只存 Worker secret。面板、订阅、上报各用一套独立 token。

## 成本

三台 `f1-micro` + 10 GB `pd-standard` + Standard 网络层级，只开一台时月成本约 $10（算力 $6.6 + IPv4 $3.65 + 磁盘 $0.4，另两台关机只收磁盘 $0.96），Google AI Pro 的 $10/月赠金基本能覆盖。三台全开约 $17/月。

## 安全说明

本仓库对外公开。仓库里**没有任何可用凭据**：UUID、Reality 私钥/公钥、ShortId、DuckDNS token、面板口令、订阅 token、服务账号私钥全部在仓库外。历史上曾有旧提交把渲染后的凭据带进过版本库，2026-11-29 已整套轮换作废（UUID + Reality 密钥对 + ShortId 全换，旧值连不上任何节点），之后的提交只含模板与占位符。

| 值 | 存放位置 |
|---|---|
| 节点凭据（UUID / Reality 密钥对 / ShortId） | `gcp-proxy/config.sh`（本地，gitignore）+ GitHub 仓库 Secrets |
| Worker 使用的节点凭据 | Cloudflare secret：`VLESS_UUID` / `VLESS_PBK` / `VLESS_SID` |
| 面板口令 / 订阅 token / 上报 token | Cloudflare secret（`DASH_KEY` / `SUB_TOKEN` / `REPORT_TOKEN`），GitHub Secrets 里另存一份备份 |
| GCP 服务账号私钥 | 只在 Cloudflare secret `GCP_SA_KEY` |
| DuckDNS token | 实例 metadata `ddns-token`，运行时读取 |

生成物一律不入库，因为它们含真值：`gcp-proxy/startup-script.sh`、`gcp-proxy/test-node.sh`、`gcp-proxy/*.png`（二维码里就是完整链接）。

换机器怎么恢复：`gh workflow run render-node-scripts`，用仓库 Secrets 重新渲染出 `startup-script.sh` 下载使用（Secret 值本身读不回来）。`config.sh` 丢了不影响线上，节点上的 `/etc/sing-box/config.json` 里也有完整私钥。

轮换流程（本仓库 2026-11-29 已按此跑过一遍）：

1. `sing-box generate reality-keypair` 生成新密钥对，`uuidgen` 生成新 UUID，随便取 8 位十六进制当 ShortId；写进 `config.sh`
2. `./render.sh` → 三台 `gcloud compute instances add-metadata --metadata-from-file=startup-script=...` → `instances reset` 让节点重新读配置
3. `gh secret set NODE_UUID / NODE_REALITY_PRIVATE_KEY / NODE_REALITY_PUBLIC_KEY / NODE_REALITY_SHORT_ID`
4. Worker 侧 `wrangler secret put VLESS_UUID / VLESS_PBK / VLESS_SID`
5. 验证：`test-node.sh` 在节点本机跑一遍端到端（能拿到出口 IP 即成功），再拉一次 `/sub/<SUB_TOKEN>` 确认 6 条链接里的 UUID/pbk/sid 都是新值

**别自己拍 X25519 密钥对。** 用 OpenSSL / `cryptography` 从私钥推公钥，数学上对得上、但实测 REALITY 握手报 `reality verification failed`；用 `sing-box generate reality-keypair` 生成的一次通过。

## CI

| workflow | 触发 | 做什么 |
|---|---|---|
| `verify` | push / PR | `bash -n` + `py_compile`，再扫一遍仓库里有没有明文 UUID / 私钥，有就 fail |
| `render-node-scripts` | 手动 | 用仓库 Secrets 渲染 `startup-script.sh` / `test-node.sh`，作为 artifact 下载 |

## 已验证

- 客户端实测出口：台北 / 东京 / 新加坡三地 IP 归属正确，YouTube / Google / OpenAI 均 200，TTFB ≈ 0.65–0.68s。
- 切换实测：SG → TW 时 TW 先起、62 秒后 SG 才停，重叠期间两台都可用；DDNS 自动跟到新 IP，订阅自动切换。
- 断网自愈：手动把 DuckDNS 记录改成错误 IP，节点上的 `ddns.service` 4 秒内改回真实 IP。
