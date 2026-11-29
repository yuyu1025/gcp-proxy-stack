# 节点侧说明（GCP 三地代理机）

本目录负责三台 GCP 代理节点（台湾 / 东京 / 新加坡）的初始化、端到端自检与本地 CLI 启停。整体架构与一键部署见根目录 [README.md](../README.md)，控制面详见 [worker/README.md](../worker/README.md)。

## 文件说明

| 文件 | 说明 |
|---|---|
| `config.example.sh` | 本地配置模板；复制为 `config.sh`（不入库）供 `render.sh` 与 `node.sh` 读取 |
| `render.sh` | 用 `PANEL_URL` 渲染出 `startup-script.sh` 与 `test-node.sh`（生成物不入库，不含任何密钥） |
| `startup-script.template.sh` | 实例开机初始化模板：BBR → sing-box → 拉取 `<PANEL_URL>/agent.sh` → 回报 `/api/ready` |
| `test-node.template.sh` | 节点端到端自检脚本：读本地配置与公钥，起临时本地 socks5 回连 443 端口校验 REALITY 握手 |
| `node.sh` | 本地 `gcloud` 开关机切换脚本（备用，日常推荐走面板的滚动切换） |

## 节点规格与网络约定

| 默认实例名 | 区域 | 推荐机型 | 磁盘 | 网络层级 |
|---|---|---|---|---|
| `gcp-tw-proxy` | `asia-east1-b`（台湾彰化） | `f1-micro`（可选 `e2-micro`） | 10 GB `pd-standard` | `STANDARD` |
| `gcp-jp-proxy` | `asia-northeast1-b`（东京） | `f1-micro` | 10 GB `pd-standard` | `STANDARD` |
| `gcp-sg-proxy` | `asia-southeast1-b`（新加坡） | `f1-micro` | 10 GB `pd-standard` | `STANDARD` |

- **协议栈**：Debian 12 + BBR（`fq` + `bbr`）+ sing-box（VLESS + XTLS Vision + REALITY，默认 SNI `www.apple.com`，端口 `443`）。
- **节点标识**：推荐在实例 metadata 中显式写入 `node-id=<id>`（如 `tw`、`jp`、`sg`）；未写时自动回退按 `gcp-<id>-proxy` 实例名推导。
- **防火墙**：公网仅放行 `tcp:443`（tag `proxy-443`）；SSH 仅允许 IAP 隧道（`35.235.240.0/20`），建议删除默认的 `default-allow-ssh`（全网 22）规则。

## 初始化与自检

```bash
cd node
cp config.example.sh config.sh      # 填入 PANEL_URL 与 GCP_PROJECT
./render.sh                         # 生成 startup-script.sh / test-node.sh

# 通过 IAP 隧道登录节点
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap

# 查看初始化与节点代理日志
tail -n 50 /var/log/proxy-setup.log # 看到 BOOTSTRAP_DONE 表示初始化完成且 sing-box 活跃
tail -n 50 /var/log/proxy-agent.log # 流量上报与凭据同步日志

# 端到端自检（通过本地回环 443 验证 REALITY 握手与出口 IP）
gcloud compute ssh gcp-tw-proxy --zone=asia-east1-b --tunnel-through-iap \
  --command="sudo bash -s" < test-node.template.sh
```

## 本地 CLI 切换（备用）

```bash
./node.sh status     # 查看三台实例状态与公网 IP
./node.sh tw         # 切换到台湾（关其余节点 → 开目标节点 → 等待 DDNS 同步）
./node.sh jp         # 切换到东京
./node.sh sg         # 切换到新加坡
./node.sh off        # 全部关机（仅留磁盘保管费）
```

> **注意**：`node.sh` 是先关旧机再开新机，切换期间会短暂断线；面板的「切换到这里」为滚动切换，不断线。日常操作以面板为准，避免两边同时操作互相覆盖。节点链接、订阅地址与轮换入口均在面板获取，本地不保存私钥或拼装链接。

## DuckDNS 与凭据位置

- **DuckDNS**：A 记录由 Worker Cron 每分钟比对 GCP 实际公网 IP 维护（无变化时每小时强刷防漂移），节点上无 `ddns.service`，metadata 不存 DuckDNS Token。如需彻底隔离或更换 Token（DuckDNS 为账号级 Token，无重置接口），建议更换账号或改为 Cloudflare DNS API。
- **凭据存储**：REALITY 私钥仅存于节点本地 `/etc/sing-box/reality.key`（`600` 权限）；UUID / `short_id` / 公钥加密存在 Worker KV；重装单台节点时只需挂载 `startup-script`、`report-token` 与 `node-id` metadata，开机后会自动拉取凭据并重生密钥对。

## 成本参考（按 GCP 官方 SKU 单价，不含赠金）

| 项目 | 估算月费 |
|---|---|
| 1 台 `f1-micro` 算力（730h，含持续使用折扣） | 约 $4.6 – $6.6 |
| 1 个活跃外部 IPv4（$0.005/h × 730h；关机释放不计费） | $3.65 |
| 3 块 10 GB `pd-standard`（台湾 $0.40 + 东京 $0.52 + 新加坡 $0.44） | $1.36 |
| **单台运行 + 两台冷备合计** | **约 $9.9 – $10.6 / 月** |

配合 Google Developer Program / Google AI Pro 的 `$10/月` 赠金，单台轮流开机且流量不超免费额度时实际自费约 `$0–1/月`。超出 Standard 免费出网额度后约 `$0.11/GiB`；建议在 GCP Billing 同时配置含赠金净支出与不含赠金毛支出两条预算告警。
