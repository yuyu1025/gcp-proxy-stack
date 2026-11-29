# CLI 部署、预热与端到端验收手册

本手册对应 Stage 5 与 Stage 6 的精确命令，已规避仓库脚本中的实际边界条件。所有命令默认在 `gcp-proxy-stack` 仓库根目录执行。

---

## 1. 预写 `deploy.env` 并运行 `setup.sh`

`setup.sh` 会在参数已存在于 `deploy.env` 时直接复用；配合 `< /dev/null` 可完全非交互执行。

```bash
# 从账本读出变量
GCP_PROJECT=$(./skill/scripts/state.sh get GCP_PROJECT)
CF_ACCOUNT_ID=$(./skill/scripts/state.sh get CF_ACCOUNT_ID)
PANEL_HOST=$(./skill/scripts/state.sh get PANEL_HOST)
DDNS_PREFIX=$(./skill/scripts/state.sh get DDNS_PREFIX)
DUCK_TOKEN=$(./skill/scripts/state.sh get DDNS_TOKEN)
MACHINE_TYPE="${MACHINE_TYPE:-f1-micro}"   # 贴合 $10 赠金默认 f1-micro；按用户选择可改 e2-micro

umask 077
cat > deploy.env <<EOF
GCP_PROJECT='${GCP_PROJECT}'
CF_ACCOUNT_ID='${CF_ACCOUNT_ID}'
PANEL_HOST='${PANEL_HOST}'
DDNS_PREFIX='${DDNS_PREFIX}'
DUCK_TOKEN='${DUCK_TOKEN}'
MACHINE_TYPE='${MACHINE_TYPE}'
QUOTA_GIB='200'
SNI='www.apple.com'
EOF
chmod 600 deploy.env
```

先干跑核对，再正式执行：

```bash
./setup.sh --dry-run < /dev/null
./setup.sh < /dev/null
```

> ⚠️ 注意：`deploy.env` 含 `DUCK_TOKEN` 等敏感信息，切勿 `git add`。

---

## 2. 核对 `PANEL_URL`

`setup.sh` 会先部署 Worker，再渲染节点开机脚本并建 VM：
- 有 `PANEL_HOST`（自定义域）时，`PANEL_URL="https://${PANEL_HOST}"`，且 `render-wrangler.py` 会自动写入 `custom_domain = true` 路由。
- `PANEL_HOST=""` 时，`setup.sh` 会自动从 `wrangler deploy` 输出捕获 `https://*.workers.dev` 写入 `node/config.sh` 与 `deploy.env`；`render-wrangler.py` 会自动跳过 `.workers.dev` 后缀不生成 `[[routes]]`，后续重跑 `./setup.sh` 同样安全。

---

## 3. 确认 DuckDNS 同步（并按需写入密钥库）

`setup.sh` 在 `DUCK_TOKEN` 非空时会将其写入 Worker Secret 作首次种子；执行以下命令立即验证并同步当前开机节点 IP（若返回 `hasToken: false`，再通过 `/api/secret` 显式写入加密 KV `sec:duck:v1`）：

```bash
. ./node/config.sh

# 1. 立即同步当前开机节点的公网 IP 到 DuckDNS
RES=$(curl -fsS "${PANEL_URL}/api/dns?k=${DASH_KEY}")
echo "$RES"

# 2. 若 hasToken 为 false（如后续补填或替换 Token），加密写入 Worker KV 后再同步一次
if printf '%s' "$RES" | grep -q '"hasToken": *false'; then
  curl -fsS -X POST "${PANEL_URL}/api/secret?k=${DASH_KEY}" \
    -H 'content-type: application/json' \
    -d "{\"kind\":\"duck\",\"token\":\"${DUCK_TOKEN}\"}"
  curl -fsS "${PANEL_URL}/api/dns?k=${DASH_KEY}"
fi
```

检查返回 JSON：应看到 `"ok": true`、`"hasToken": true`，以及 `"synced"` 中列出当前开机节点的域名与公网 IP。

---

## 4. 三节点预热（补齐 6 条订阅入口）

Worker 的订阅接口只输出**已经回报过 REALITY 公钥**（`hasKey: true`）的节点。`setup.sh` 建完三台 VM 后会立刻关掉第 2、3 台，导致冷备机尚未跑完开机脚本。因此必须依次拉起未回报公钥的节点：

```bash
# 查看各节点 hasKey 状态
curl -fsS "${PANEL_URL}/api/state?k=${DASH_KEY}&force=1" | python3 -m json.tool
```

针对每个 `secrets.nodes.<id>.hasKey == false` 的节点（例如先 `tw` 等就绪，再切 `jp`，再切 `sg`，最后切回用户首选主用地区如 `tw`）：

```bash
# 切到目标节点（示例：jp）
curl -fsS -X POST "${PANEL_URL}/api/power?k=${DASH_KEY}" \
  -H 'content-type: application/json' \
  -d '{"node":"jp"}' >/dev/null

# 轮询等待目标节点 RUNNING 且 hasKey=true（首次装 sing-box 约需 60–120 秒）
for i in $(seq 1 24); do
  OUT=$(curl -fsS "${PANEL_URL}/api/state?k=${DASH_KEY}&force=1")
  DONE=$(printf '%s' "$OUT" | python3 -c '
import json,sys
d=json.load(sys.stdin)
n=next(x for x in d["nodes"] if x["id"]=="jp")
hk=d["secrets"]["nodes"]["jp"]["hasKey"]
print(n["status"], hk, bool(d["switching"]))
')
  echo "[$i] jp: $DONE"
  case "$DONE" in "RUNNING True False") break ;; esac
  sleep 10
done
```

三台节点全部 `hasKey == true` 后，把电源切回用户选定的主用地区（默认 `tw`），并再触发一次强刷 DNS：

```bash
curl -fsS -X POST "${PANEL_URL}/api/power?k=${DASH_KEY}" \
  -H 'content-type: application/json' \
  -d '{"node":"tw"}' >/dev/null
# 等切换完成（switching 为 null 且仅 tw 为 RUNNING）后同步 DNS
curl -fsS "${PANEL_URL}/api/dns?k=${DASH_KEY}"
```

---

## 5. 防火墙安全收口

检查是否残留公网全开放的 SSH/RDP 规则：

```bash
gcloud compute firewall-rules list --project="$GCP_PROJECT" \
  --format="table(name,direction,sourceRanges,allowed,targetTags)"
```

若存在 `default-allow-ssh`（`0.0.0.0/0` 放行 22）且确认该项目无其他业务依赖（非新建项目需先征得用户同意）：

```bash
gcloud compute firewall-rules delete default-allow-ssh --project="$GCP_PROJECT" --quiet
```

---

## 端到端验收清单

逐项执行并记录结果：

```bash
. ./node/config.sh

# 1. Worker 存活与状态检查
curl -fsS "${PANEL_URL}/healthz" && echo ""
curl -fsS "${PANEL_URL}/api/state?k=${DASH_KEY}&force=1" | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d["ok"], "state not ok"
assert d["controlEnabled"], "GCP SA missing"
assert d["secrets"]["duck"], "DuckDNS token missing"
assert not d["secrets"]["broken"], f"vault broken: {d[\"secrets\"][\"broken\"]}"
running=[n["id"] for n in d["nodes"] if n["status"]=="RUNNING"]
missing=[nid for nid,v in d["secrets"]["nodes"].items() if not v["hasKey"]]
print("running:", running, "missing_key:", missing, "cron_err:", repr(d["cron"]["err"]))
assert len(running)==1, f"expected 1 running node, got {running}"
assert not missing, f"nodes missing pubkey: {missing}"
'

# 2. 验证 Base64 通用订阅（必须为 6 条）
curl -fsS "${PANEL_URL}/sub/${SUB_TOKEN}" | base64 -d | tee /tmp/sub-check.txt
test "$(grep -c '^vless://' /tmp/sub-check.txt)" -eq 6 && echo "Base64 订阅 6 条 OK"
rm -f /tmp/sub-check.txt

# 3. 验证 Clash YAML 订阅
curl -fsS "${PANEL_URL}/sub/${SUB_TOKEN}?target=clash" | grep -c 'type: vless'
# 期望输出 6

# 4. 验证当前运行节点的 DuckDNS 解析与实例公网 IP 一致
RUN_IP=$(gcloud compute instances describe gcp-tw-proxy --project="$GCP_PROJECT" --zone=asia-east1-b \
  --format="value(networkInterfaces[0].accessConfigs[0].natIP)")
DNS_IP=$(dig +short "${DDNS_PREFIX}-tw.duckdns.org" @1.1.1.1 | head -1)
echo "VM IP=$RUN_IP  DNS IP=$DNS_IP"
test -n "$RUN_IP" && test "$RUN_IP" = "$DNS_IP" && echo "DuckDNS 解析一致 OK"

# 5. 通过 IAP SSH 在当前运行节点做 REALITY 端到端握手自检
gcloud compute ssh gcp-tw-proxy --project="$GCP_PROJECT" --zone=asia-east1-b \
  --tunnel-through-iap --command="sudo bash -s" < node/test-node.template.sh
```

验收通过标准：
- `test-node.template.sh` 输出 `CONFIG_OK`，且 `through-proxy test` 返回该节点公网 IP JSON。
- 如用户要求，还可用 `PANEL_BASE="$PANEL_URL" DASH_KEY="$DASH_KEY" python3 worker/watch.py jp 20` 观察一次滚动切区（完成后切回主区）。

---

## 常见故障速查

| 现象 | 原因 | 处理方式 |
|---|---|---|
| `/sub/<token>` 返回 `503 no node credentials yet` | 节点还没跑完开机脚本，或 `PANEL_URL` 无法访问 | IAP SSH 登录节点查 `/var/log/proxy-setup.log` 和 `/var/log/proxy-agent.log`；确认 `PANEL_URL` 正确并重启 `proxy-agent.service` |
| 订阅里只有 2 条或 4 条，缺部分地区 | 关机冷备节点未开机回报公钥（`hasKey: false`） | 按第 4 节依次 `POST /api/power` 预热缺公钥的节点 |
| `wrangler deploy` 报 `custom_domain` 错误 | `PANEL_HOST` 指向未托管在当前 Cloudflare 账号的域名 | 确认目标根域已在当前 CF 账号且状态为 Active，或留空改用 `workers.dev` |
| `/api/dns` 返回 `hasToken: false` 或 DuckDNS 不更新 | 未把 `DUCK_TOKEN` 写入 Worker 密钥库 | 执行第 3 节 `POST /api/secret` 写入 `kind=duck` |
| `GET /api/rotate` 或 `GET /api/dns` 返回 `403` | 状态变更类 GET 端点禁止仅凭 Cookie 鉴权（防 CSRF） | URL 中显式带上 `?k=<DASH_KEY>`，或改用 `POST` |
| Python 脚本请求面板返回 Cloudflare `403` | Cloudflare 拦截默认 `python-urllib` UA | 加上请求头 `User-Agent: curl/8.7.1`（参考 `worker/watch.py`） |
| 客户端连上报 `reality verification failed` | 本地密钥对不是由 `sing-box generate reality-keypair` 生成，或客户端未刷新订阅 | 触发一次 `/api/rotate?k=<DASH_KEY>&node=<id>`，等 60 秒后刷新客户端订阅 |
