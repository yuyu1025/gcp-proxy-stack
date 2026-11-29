# GCP 三地代理节点 + Cloudflare Worker 控制台

用 Google Cloud 的三台 `f1-micro`（台湾 / 东京 / 新加坡）跑 sing-box，外面套一个 Cloudflare Worker 做订阅下发、流量统计、一键盘切换区，**以及密钥管理**。

设计目标是「一个订阅地址、六个入口、换区不用重新导入」：三个地区各有两条节点（固定名 + 带本区剩余流量的名字），切换地区时先在面板点一下，新机器就绪后再关旧机器，切换期间两台同时在跑。

```
                        ┌──────────────────────────────┐
   手机 / 电脑  ───────▶│ Cloudflare Worker            │
   (订阅 + 面板)        │ gcp.example.com              │
                        │  ├ /              控制台      │
                        │  ├ /sub/<token>   订阅（6 条）│
                        │  ├ /api/power     开关机      │
                        │  ├ /api/rotate    轮换密钥    │
                        │  ├ /api/node/*    节点取凭据  │
                        │  └ /api/report    流量上报    │
                        │  KV：AES-GCM 加密的密钥库     │
                        └──────────┬───────────────────┘
                                   │ Compute API（服务账号，仅 start/stop/get）
              ┌────────────────────┼────────────────────┐
              ▼                    ▼                    ▼
      gcp-tw-proxy          gcp-jp-proxy         gcp-sg-proxy
      f1-micro              f1-micro             f1-micro
      sing-box + Reality    sing-box + Reality   sing-box + Reality
      ├ 私钥只在本机         │                    │
      └ 每分钟向面板同步凭据 ─┘（UUID/short_id 变了就自己换，并回报公钥）

      DuckDNS 的 A 记录由 Worker 按 GCP 实际公网 IP 维护，节点上不存 token
```

## 目录

| 路径 | 内容 |
|---|---|
| `node/` | 节点侧：开机脚本模板（装 sing-box + BBR + 拉取面板下发的代理）、本地开关机脚本 |
| `worker/` | Cloudflare Worker：面板 UI、订阅生成、流量聚合、滚动切换、加密密钥库、轮换、DuckDNS |
| `setup.sh` | 一条命令把整套东西装进自己的账号（GCP + Cloudflare） |

**仓库里没有任何凭据。** 开机脚本只有面板地址，节点凭据在节点本地生成、经加密后存在 Worker 的 KV 里，主密钥是唯一的 Worker secret。

## 快速开始

```bash
./setup.sh            # 交互式：选项目 / 域名 / 机型，建实例、防火墙、服务账号、KV、部署 Worker
```

脚本会生成一幅 `MASTER_KEY`（AES-256-GCM，只写进 Worker secret 和本地 `node/config.sh`），幂等，可重跑。

手动部署也可以：

```bash
# 节点侧
cd node
cp config.example.sh config.sh      # 只填 PANEL_URL（可选 DUCK_TOKEN）
./render.sh                         # 生成 startup-script.sh / test-node.sh（不入库）

gcloud compute instances create gcp-tw-proxy \
  --zone=asia-east1-b --machine-type=f1-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=10GB --boot-disk-type=pd-standard \
  --network-interface=network-tier=STANDARD,subnet=default \
  --tags=proxy-443 \
  --metadata-from-file=startup-script=startup-script.sh \
  --metadata=report-token=<随机串>

# 控制台
cd ../worker
cp wrangler.example.toml wrangler.toml   # 填 account_id / KV id / GCP_PROJECT / NODES_JSON
npx wrangler deploy
npx wrangler secret put MASTER_KEY     # openssl rand -base64 32
npx wrangler secret put DASH_KEY       # 面板口令
npx wrangler secret put SUB_TOKEN      # 订阅路径 token
npx wrangler secret put REPORT_TOKEN   # 与实例 metadata 里的 report-token 一致
```

`wrangler.toml` 里是账号 ID、KV ID 和你的域名，所以**不入库**；仓库里只有模板 `worker/wrangler.example.toml`。不想本机存这些值时，用 `worker/render-wrangler.py` 从环境变量生成，或直接用 GitHub Actions 的 `deploy-worker` workflow（值放仓库 secret / variable）。

访问 `https://<你的域名>/?k=<DASH_KEY>`，会写 30 天 cookie。GCP 服务账号和 DuckDNS token 都可以留到面板里填（加密入库）。

开机脚本幂等：装 sing-box、开 BBR、拉 `/agent.sh` 装节点代理，日志在 `/var/log/proxy-setup.log`，看到 `BOOTSTRAP_DONE` 就是跑完了。

## 密钥怎么管

这是这套东西和「把凭据写死在开机脚本里」最大的区别：

| 东西 | 在哪 |
|---|---|
| AES-256-GCM 主密钥 | Worker secret `MASTER_KEY`（唯一的密钥类 secret） |
| 每个节点的 UUID / short_id / Reality **公钥** | KV，AES-GCM 加密后存，分区保存（nodes / gcp / duck 各自一条，避免读改写互相覆盖） |
| Reality **私钥** | 只在节点磁盘 `/etc/sing-box/reality.key`（600 权限），**面板和 Worker 都拿不到** |
| GCP 服务账号 | 面板里粘贴 → 加密进 KV（老的 `GCP_SA_*` secret 只作首次种子） |
| DuckDNS token | 面板里粘贴 → 加密进 KV，A 记录由 cron 维护 |

流程：节点开机（或每 60 秒）向 Worker 要自己该用的 `{gen, uuid, sid}`；如果代次变了，就用 `sing-box generate reality-keypair` **在本地**生成一对新密钥、写配置、重启 sing-box，再把 **公钥** 报给 Worker；Worker 收到回报才把订阅切到新凭据。

所以：

- 轮换 = 面板点一下，或直接访问 `/api/rotate?k=<DASH_KEY>&node=all`（`node=tw` 只换一个区）
- 节点 60 秒内自动生效，订阅地址不变，**客户端刷新一次订阅**即可
- 私钥从不离开节点；KV 或面板泄露也拿不到能冒充节点的东西
- 轮换期间订阅仍发旧凭据（节点还没确认），确认后才切，避免中间态的坏链接

## 关键设计

**订阅固定 6 条，永不重导入。** 每个地区两条指向同一台机器、同一套参数，只有显示名不同：

```
台湾-台北          ← 固定名，代理链/分流规则引用这个，不会变
台湾-剩余 199.9GB  ← 只减台湾自己的用量，客户端里一眼看到余量
日本-东京 / 日本-剩余 …
新加坡  / 新加坡-剩余 …
```

**滚动切换，不断线。** 点「切换到这里」后：先 start 目标机 → 目标机就绪后 POST `/api/ready` → 收到回报才 stop 旧机；150 秒没收到就超时兜底。收尾有三条触发路径（cron 每分钟、面板轮询时 `waitUntil`、手动 `/api/reconcile`），点完关掉页面也会自己完成。

**流量按地区计量。** 节点代理每 5 分钟读网卡 `tx_bytes`（`/var/lib/proxy-agent/counter` 处理重启归零和跨月），POST 给 Worker 按月存最大值。面板/订阅按「每区 200 GB、合计 600 GB」展示——这是产品口径，GCP 官方把 Standard 层级这项写作账号级合计，两者不完全一致，超出部分约 $0.11/GB。

**DuckDNS 交给 Worker。** cron 读 GCP 上的实际 `natIP`，变了才调 DuckDNS 更新接口（token 从密钥库取）。节点上已经没有 `ddns.service`，metadata 里也没有 token。

**权限最小化。** Worker 用一个专用服务账号，只绑自定义角色 `proxyPowerSwitch`（`compute.instances.get|start|stop`），没有删除/改配置/动磁盘的能力。面板、订阅、上报各用一套独立 token。

## 成本

三台 `f1-micro` + 10 GB `pd-standard` + Standard 网络层级，只开一台时月成本约 $10（算力 $6.6 + IPv4 $3.65 + 磁盘 $0.4，另两台关机只收磁盘 $0.96），Google AI Pro 的 $10/月赠金基本能覆盖。三台全开约 $17/月。

## 安全说明

本仓库对外公开，**仓库里没有任何可用凭据**：UUID、Reality 私钥/公钥、short_id、DuckDNS token、面板口令、订阅 token、服务账号私钥全部在仓库外。历史上曾有旧提交把渲染后的凭据带进过版本库，2026-11-29 已整套轮换作废，之后节点改为「本地生成密钥对 + 面板下发凭据」，渲染出的脚本里也不再含密钥。

生成物一律不入库：`node/startup-script.sh`、`node/test-node.sh`、`node/config.sh`、`worker/wrangler.toml`。

丢了怎么办：

- `config.sh` 丢了：不影响线上，它现在只存 `MASTER_KEY` 和面板地址；`MASTER_KEY` 在 Worker secret 里（读不回来，但可以从本地 1Password 之类的地方找备份）
- `MASTER_KEY` 丢了：密钥库解不开，面板会显示「密钥库解不开」。重新 `wrangler secret put MASTER_KEY` 换一把新的，然后面板点「全部节点排入轮换」——节点会重生成密钥对并把新公钥报上来，密钥库以节点回报为准重建
- 单台机器要重装：直接重建实例、写 `startup-script` 和 `report-token`，开机会自己领一套新凭据

**别自己拍 X25519 密钥对。** 用 OpenSSL / `cryptography` 从私钥推公钥，数学上对得上、但实测 REALITY 握手会报 `reality verification failed`；一律用 `sing-box generate reality-keypair`。

## CI

| workflow | 触发 | 做什么 |
|---|---|---|
| `verify` | push / PR | `bash -n` + `py_compile` + esbuild 打包；校验 `wrangler.example.toml` 与生成器一致；扫明文凭据和硬编码的 Cloudflare 资源 ID，命中就 fail |
| `render-node-scripts` | 手动 | 用 Repository variable `PANEL_URL` 渲染 `startup-script.sh` / `test-node.sh`，作为 artifact 下载 |
| `deploy-worker` | 手动 | 从仓库 secret / variable 生成 `wrangler.toml` 并部署 Worker，账号 ID 不用进仓库 |

## 已验证

- 客户端实测出口：台北 / 东京 / 新加坡三地 IP 归属正确，YouTube / Google / OpenAI 均 200，TTFB ≈ 0.65–0.68s。
- 切换实测：SG → TW 时 TW 先起、62 秒后 SG 才停，重叠期间两台都可用；DDNS 自动跟到新 IP，订阅自动切换。
- 轮换实测（2026-11-29）：`/api/rotate?node=tw` 后节点在 66 秒内取到新代次、重生密钥对、重启并回报；订阅里的 uuid/pbk/sid 随之更新，节点侧端到端 204 通过（同一凭据从公网 IP 回连也通过）。
