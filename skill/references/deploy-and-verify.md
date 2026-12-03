# CLI 部署、Zero Trust 配置、预热与端到端验收手册

本手册对应 Stage 5 与 Stage 6 的精确命令，已规避仓库脚本中的实际边界条件。所有命令默认在 `gcp-proxy-stack` 仓库根目录执行。

---

## 1. 预写 `deploy.env` 并运行 `setup.sh`

`setup.sh` 会在参数已存在于 `deploy.env` 时直接复用；配合 `< /dev/null` 可完全非交互执行。

```bash
# 从账本读出变量
GCP_PROJECT=$(./skill/scripts/state.sh get GCP_PROJECT)
CF_ACCOUNT_ID=$(./skill/scripts/state.sh get CF_ACCOUNT_ID)
PANEL_HOST=$(./skill/scripts/state.sh get PANEL_HOST)
ACCESS_EMAIL=$(./skill/scripts/state.sh get ACCESS_EMAIL)
DDNS_PREFIX=$(./skill/scripts/state.sh get DDNS_PREFIX)
DUCK_TOKEN=$(./skill/scripts/state.sh get DDNS_TOKEN)
MACHINE_TYPE="${MACHINE_TYPE:-f1-micro}"   # 贴合 $10 赠金默认 f1-micro；按用户选择可改 e2-micro

umask 077
cat > deploy.env <<EOF
GCP_PROJECT='${GCP_PROJECT}'
CF_ACCOUNT_ID='${CF_ACCOUNT_ID}'
PANEL_HOST='${PANEL_HOST}'
ACCESS_EMAIL='${ACCESS_EMAIL}'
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

> ⚠️ 注意：`deploy.env` 与 `node/config.sh` 含 `DUCK_TOKEN`、`MASTER_KEY`、`CF_ACCESS_CLIENT_SECRET` 等敏感信息，切勿 `git add`。

---

## 2. 使用 Cloudflare CLI (`cf zero-trust`) 单独配置或核对 Zero Trust

`setup.sh` 已自动完成以下全部步骤；若需对已有部署单独开启或排查 Zero Trust，可直接用 `cf` CLI 执行（注意始终传入 `CLOUDFLARE_ACCOUNT_ID` 避免多账号交互选择）：

```bash
export CLOUDFLARE_ACCOUNT_ID="<32位账号ID>"
export PANEL_HOST="gcp.example.com"
export ACCESS_EMAIL="you@example.com"

# 1. 查看 Zero Trust 组织，提取 auth_domain 作为 ACCESS_TEAM_DOMAIN
cf zero-trust organizations list -q

# 2. 创建可复用 Allow 策略（切勿在应用 body 里写旧版 inline policy）
cf zero-trust access policies create \
  --name "gcp-proxy-panel: allow ${ACCESS_EMAIL}" \
  --decision allow \
  --include "[{\"email\":{\"email\":\"${ACCESS_EMAIL}\"}}]" -q

# 3. 创建专属 CLI Service Token 与对应的可复用 non_identity 策略（用于验收与 watch.py）
#    注意 client_secret 仅返回一次，立刻落盘到 600 权限文件
cf zero-trust access service-tokens create --name "gcp-proxy-panel-cli" --duration 8760h -q

cf zero-trust access policies create \
  --name "gcp-proxy-panel: CLI service token" \
  --decision non_identity \
  --include '[{"service_token":{"token_id":"<上一步返回的 service token id>"}}]' -q

# 4. 创建单个 Self-Hosted Access 应用，仅保护 <PANEL_HOST>/admin/*
#    /sub/*、/healthz、/agent.sh、/api/node/*、/api/report、/api/ready 天然在 /admin/* 之外，零 Bypass 应用！
cf zero-trust access applications create --body "{
  \"name\": \"GCP Proxy Panel\",
  \"type\": \"self_hosted\",
  \"domain\": \"${PANEL_HOST}/admin/*\",
  \"destinations\": [{\"type\": \"public\", \"uri\": \"${PANEL_HOST}/admin/*\"}],
  \"session_duration\": \"24h\",
  \"http_only_cookie_attribute\": true,
  \"app_launcher_visible\": true,
  \"policies\": [
    {\"id\": \"<allow_policy_id>\", \"precedence\": 1},
    {\"id\": \"<service_token_policy_id>\", \"precedence\": 2}
  ]
}" -q

# 5. 将返回的 aud 写入 ACCESS_AUD，重生成 worker/wrangler.toml 并部署 Worker
```

---

## 3. 确认 DuckDNS 同步（并按需写入密钥库）

`setup.sh` 在 `DUCK_TOKEN` 非空时会将其写入 Worker Secret 作首次种子；执行以下命令通过 Service Token 立即验证并同步当前开机节点 IP：

```bash
. ./node/config.sh
AUTH_HDRS=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}")

# 1. 立即同步当前开机节点的公网 IP 到 DuckDNS
RES=$(curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/dns")
echo "$RES"

# 2. 若 hasToken 为 false（如后续补填或替换 Token），加密写入 Worker KV 后再同步一次
if printf '%s' "$RES" | grep -q '"hasToken": *false'; then
  curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/secret" \
    -H 'content-type: application/json' \
    -d "{\"kind\":\"duck\",\"token\":\"${DUCK_TOKEN}\"}"
  curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/dns"
fi
```

检查返回 JSON：应看到 `"ok": true`、`"hasToken": true`，以及 `"synced"` 中列出当前开机节点的域名与公网 IP。

---

## 4. 三节点预热（补齐 6 条订阅入口）

Worker 的订阅接口只输出**已经回报过 REALITY 公钥**（`hasKey: true`）的节点。`setup.sh` 建完三台 VM 后会立刻关掉第 2、3 台，导致冷备机尚未跑完开机脚本。因此必须依次拉起未回报公钥的节点：

```bash
# 查看各节点 hasKey 状态
curl -fsS "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/state?force=1" | python3 -m json.tool
```

针对每个 `secrets.nodes.<id>.hasKey == false` 的节点（例如先 `tw` 等就绪，再切 `jp`，再切 `sg`，最后切回用户首选主用地区如 `tw`）：

```bash
# 切到目标节点（示例：jp）
curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/power" \
  -H 'content-type: application/json' \
  -d '{"node":"jp"}' >/dev/null

# 轮询等待目标节点 RUNNING 且 hasKey=true（首次装 sing-box 约需 60–120 秒）
for i in $(seq 1 24); do
  OUT=$(curl -fsS "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/state?force=1")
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
curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/power" \
  -H 'content-type: application/json' \
  -d '{"node":"tw"}' >/dev/null
# 等切换完成（switching 为 null 且仅 tw 为 RUNNING）后同步 DNS
curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/dns"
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
AUTH_HDRS=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}")

# 1. 公共端点免鉴权 + Zero Trust 拦截校验
curl -fsS "${PANEL_URL}/healthz" && echo ""
curl -fsS -o /dev/null -w "agent.sh HTTP %{http_code}\n" "${PANEL_URL}/agent.sh"
UNAUTH_CODE=$(curl -sS -o /dev/null -w "%{http_code}" "${PANEL_URL}/admin/api/state")
echo "无认证访问 /admin/api/state → HTTP ${UNAUTH_CODE}（期望 302 / 401 / 403）"
test "$UNAUTH_CODE" = "302" -o "$UNAUTH_CODE" = "401" -o "$UNAUTH_CODE" = "403"

# 2. 通过 Service Token 验证控制面状态
curl -fsS "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/state?force=1" | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d["ok"], "state not ok"
assert d["auth"]["mode"] == "access", f"expected access auth mode, got {d[\"auth\"]}"
assert d["controlEnabled"], "GCP SA missing"
assert d["secrets"]["duck"], "DuckDNS token missing"
assert not d["secrets"]["broken"], f"vault broken: {d[\"secrets\"][\"broken\"]}"
running=[n["id"] for n in d["nodes"] if n["status"]=="RUNNING"]
missing=[nid for nid,v in d["secrets"]["nodes"].items() if not v["hasKey"]]
print("auth:", d["auth"]["mode"], "running:", running, "missing_key:", missing, "cron_err:", repr(d["cron"]["err"]))
assert len(running)==1, f"expected 1 running node, got {running}"
assert not missing, f"nodes missing pubkey: {missing}"
'

# 3. 首次获取并签发加密订阅 Token（存于 KV sec:sub:v1）
SUB_RES=$(curl -fsS -X POST "${AUTH_HDRS[@]}" "${PANEL_URL}/admin/api/sub-token" \
  -H 'content-type: application/json' -d '{}')
SUB_URL=$(printf '%s' "$SUB_RES" | python3 -c 'import json,sys;d=json.load(sys.stdin);assert d["ok"] and d["url"];print(d["url"])')
echo "订阅 Token 已加密入库（created=$(printf '%s' "$SUB_RES" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("created"))')）"

# 4. 免 Access 头直接验证 Base64 通用订阅（必须为 6 条）与 Clash YAML 订阅
curl -fsS "${SUB_URL}" | base64 -d | tee /tmp/sub-check.txt >/dev/null
test "$(grep -c '^vless://' /tmp/sub-check.txt)" -eq 6 && echo "Base64 订阅 6 条 OK"
rm -f /tmp/sub-check.txt
test "$(curl -fsS "${SUB_URL}?target=clash" | grep -c 'type: vless')" -eq 6 && echo "Clash 订阅 6 条 OK"

# 5. 验证当前运行节点的 DuckDNS 解析与实例公网 IP 一致
RUN_IP=$(gcloud compute instances describe gcp-tw-proxy --project="$GCP_PROJECT" --zone=asia-east1-b \
  --format="value(networkInterfaces[0].accessConfigs[0].natIP)")
DNS_IP=$(dig +short "${DDNS_PREFIX}-tw.duckdns.org" @1.1.1.1 | head -1)
echo "VM IP=$RUN_IP  DNS IP=$DNS_IP"
test -n "$RUN_IP" && test "$RUN_IP" = "$DNS_IP" && echo "DuckDNS 解析一致 OK"

# 6. 通过 IAP SSH 在当前运行节点做 REALITY 端到端握手自检
gcloud compute ssh gcp-tw-proxy --project="$GCP_PROJECT" --zone=asia-east1-b \
  --tunnel-through-iap --command="sudo bash -s" < node/test-node.template.sh
```

验收通过标准：
- 无认证请求 `/admin/api/state` 被拦截，公共端点 `/healthz`、`/agent.sh`、`/sub/<token>` 正常放行。
- `test-node.template.sh` 输出 `CONFIG_OK`，且 `through-proxy test` 返回该节点公网 IP JSON。
- 如用户要求，还可用 `PANEL_BASE="$PANEL_URL" CF_ACCESS_CLIENT_ID="$CF_ACCESS_CLIENT_ID" CF_ACCESS_CLIENT_SECRET="$CF_ACCESS_CLIENT_SECRET" python3 worker/watch.py jp 20` 观察一次滚动切区（完成后切回主区）。

---

## 常见故障速查

| 现象 | 原因 | 处理方式 |
|---|---|---|
| `cf zero-trust` 报交互选账号或卡住 | 账号下有多个 Cloudflare Account，未指定账号 ID | 执行前设置 `export CLOUDFLARE_ACCOUNT_ID="<32位账号ID>"` 并加 `-q` |
| 访问 `/admin/` 被 Worker 返回 `401 缺少 Cf-Access-Jwt-Assertion` | 直接访问了未受 Access 保护的 `workers.dev` 入口，或 Access 应用 `domain` 未设为 `<host>/admin/*` | 改用受 Access 保护的 `<PANEL_URL>/admin/`；用 `cf zero-trust access applications list` 核对 `domain` 与 `aud` 是否和 `wrangler.toml` 一致 |
| Service Token 调 `/admin/api/*` 返回 `302` 跳登录页 | Service Token 对应的 `non_identity` 可复用策略未绑定到 Access 应用 | 用 `cf zero-trust access applications update` 挂载 `non_identity` 策略（`precedence: 2`） |
| `/sub/<token>` 返回 `404` | 订阅 Token 尚未首次签发，或刚在面板执行过「轮换订阅」 | 登录 `/admin/` 点击「首次签发并获取 / 获取订阅链接」，或调用 `POST /admin/api/sub-token` 获取最新地址 |
| `/sub/<token>` 返回 `503 no node credentials yet` | 节点还没跑完开机脚本，或 `PANEL_URL` 无法访问 | IAP SSH 登录节点查 `/var/log/proxy-setup.log` 和 `/var/log/proxy-agent.log`；确认 `PANEL_URL` 正确并重启 `proxy-agent.service` |
| 订阅里只有 2 条或 4 条，缺部分地区 | 关机冷备节点未开机回报公钥（`hasKey: false`） | 按第 4 节依次 `POST /admin/api/power` 预热缺公钥的节点 |
| 轮换订阅时提示节点重启告警（`403`） | 旧版 `proxyPowerSwitch` 角色缺少 `compute.instances.reset` 权限 | 执行 `gcloud iam roles update proxyPowerSwitch --project="$GCP_PROJECT" --add-permissions=compute.instances.reset,compute.zoneOperations.get`（节点仍会在 60 秒内由定时任务拉取新密钥） |
| 切换节点失败但只显示“仍处于 TERMINATED”未显示精确 GCP 错误码 | 旧版 `proxyPowerSwitch` 角色缺少 `compute.zoneOperations.get` 权限 | 执行 `gcloud iam roles update proxyPowerSwitch --project="$GCP_PROJECT" --add-permissions=compute.zoneOperations.get` |
| `wrangler deploy` 报 `custom_domain` 错误 | `PANEL_HOST` 指向未托管在当前 Cloudflare 账号的域名 | 确认目标根域已在当前 CF 账号且状态为 Active，或留空改用 `workers.dev` |
| `/admin/api/dns` 返回 `hasToken: false` 或 DuckDNS 不更新 | 未把 `DUCK_TOKEN` 写入 Worker 密钥库 | 执行第 3 节 `POST /admin/api/secret` 写入 `kind=duck` |
| Python 脚本请求面板返回 Cloudflare `403` | Cloudflare 拦截默认 `python-urllib` UA | 加上请求头 `User-Agent: curl/8.7.1`（参考 `worker/watch.py`） |
| 客户端连上报 `reality verification failed` | 本地密钥对不是由 `sing-box generate reality-keypair` 生成，或客户端未更新订阅 | 在面板点击「轮换订阅」（统一轮换订阅 Token + 全部节点密钥 + 重启当前节点），等节点就绪后导入新订阅地址 |
