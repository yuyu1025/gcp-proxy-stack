#!/bin/bash
# 一条命令把这套东西装到自己的账号里：Cloudflare Worker 控制台（Zero Trust Access）+ GCP 三台节点。
#
#   ./setup.sh                 # 交互式，输入会记到 deploy.env，重跑会复用
#   ./setup.sh --dry-run       # 只打印要执行的命令，不建任何资源、不写任何文件
#   ./setup.sh --force         # 重新生成主密钥与服务账号私钥（会备份旧的 config.sh）
#
# 前置：装好 gcloud / node(npx) / curl / python3，并分别跑过 `gcloud auth login`、`npx wrangler login`；
#       启用 Cloudflare Zero Trust 需安装 Cloudflare CLI（`cf`）并跑过 `cf auth login`。
# 幂等：已存在的防火墙规则、服务账号、角色、SA 私钥、实例、KV、Zero Trust 策略与应用都会复用跳过，可以反复执行。
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$PWD
ENV_FILE="$ROOT/deploy.env"
CONFIG_SH="$ROOT/node/config.sh"
WRANGLER_TOML="$ROOT/worker/wrangler.toml"

DRY_RUN=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$arg" >&2; exit 1 ;;
  esac
done

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }
warn() { printf '\033[33m   ! %s\033[0m\n' "$*"; }
die()  { printf '\033[31m   x %s\033[0m\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY_RUN" = 1 ]; then printf '   $ %s\n' "$*"; else "$@"; fi
}
write_kv() { printf '%s=%q\n' "$1" "$2"; }

# 从 Cloudflare CLI (`cf`) 输出中剥离进度动画/提示行，提取完整 JSON
cf_json() {
  local raw
  raw=$(CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID" cf "$@" -q 2>&1) || {
    printf '%s\n' "$raw" >&2
    return 1
  }
  printf '%s' "$raw" | python3 -c '
import json, sys
s = sys.stdin.read()
dec = json.JSONDecoder()
for i, ch in enumerate(s):
    if ch in "{[":
        try:
            obj, _ = dec.raw_decode(s[i:])
            print(json.dumps(obj, ensure_ascii=False))
            sys.exit(0)
        except json.JSONDecodeError:
            pass
sys.stderr.write("无法从 cf 输出解析 JSON:\n" + s[:400] + "\n")
sys.exit(1)
'
}

# ---------- 前置检查 ----------
say "检查环境"
for c in gcloud node curl python3; do command -v "$c" >/dev/null || die "缺少 $c"; done
gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q . || die "先跑 gcloud auth login"
info "gcloud: $(gcloud auth list --filter=status:ACTIVE --format="value(account)" | head -1)"
WRANGLER="npx --yes wrangler@4"
HAS_CF_CLI=0
command -v cf >/dev/null 2>&1 && HAS_CF_CLI=1
if [ "$DRY_RUN" = 1 ]; then
  info "wrangler / cf: (dry-run 不检查登录)"
else
  $WRANGLER whoami >/dev/null 2>&1 || die "先跑 npx wrangler login"
  if [ "$HAS_CF_CLI" = 1 ]; then
    info "cf CLI: $(cf --version 2>/dev/null | head -1 || echo installed)"
  else
    warn "未检测到 Cloudflare CLI (cf)，将跳过 Zero Trust 自动配置（可 npm i -g @cloudflare/cli 后重跑）"
  fi
fi

# ---------- 参数 ----------
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && . "$ENV_FILE"

ask() { # ask 变量名 "提示" 默认值  —— deploy.env 里已有值就直接用
  local var=$1 prompt=$2 def=${3:-} cur
  if [ -n "${!var:-}" ]; then return 0; fi
  if [ ! -t 0 ]; then printf -v "$var" '%s' "$def"; return 0; fi
  if [ -n "$def" ]; then read -r -p "   $prompt [$def]: " cur; cur=${cur:-$def}
  else read -r -p "   $prompt: " cur; fi
  printf -v "$var" '%s' "$cur"
}

CF_DEFAULT_EMAIL=""
if [ "$DRY_RUN" != 1 ] && [ "$HAS_CF_CLI" = 1 ] && [ -z "${ACCESS_EMAIL:-}" ]; then
  CF_DEFAULT_EMAIL=$(cf auth whoami -q 2>/dev/null | python3 -c '
import json, sys
s = sys.stdin.read()
dec = json.JSONDecoder()
for i, ch in enumerate(s):
    if ch == "{":
        try:
            print(dec.raw_decode(s[i:])[0].get("email", ""))
            break
        except Exception:
            pass
' 2>/dev/null || true)
fi

say "部署参数（回车用中括号里的默认值）"
ask GCP_PROJECT "GCP 项目 ID" "$(gcloud config get-value project 2>/dev/null | grep -v '^(unset)' || true)"
[ -n "${GCP_PROJECT:-}" ] || die "GCP_PROJECT 不能为空"
ask CF_ACCOUNT_ID "Cloudflare 账号 ID（留空自动读）" ""
ask PANEL_HOST "面板域名（CF 托管，如 gcp.example.com；留空自动用 workers.dev）" ""
ask ACCESS_EMAIL "Zero Trust 允许登录的邮箱（留空则回退 DASH_KEY 口令模式）" "$CF_DEFAULT_EMAIL"
ask DDNS_PREFIX "DuckDNS 前缀（如 my-gcp → my-gcp-tw.duckdns.org）" "my-gcp"
ask DUCK_TOKEN "DuckDNS token（留空则稍后在面板里填）" ""
ask MACHINE_TYPE "机型（f1-micro 省钱 / e2-micro 性能更好）" "f1-micro"
ask QUOTA_GIB "每个地区额度（GB，仅展示用）" "200"
ask SNI "REALITY 伪装域名" "www.apple.com"

if [ -z "${NODES_JSON:-}" ]; then
  NODES_JSON=$(PREFIX="$DDNS_PREFIX" python3 - <<'PY'
import json, os
p = os.environ["PREFIX"]
def node(i, name, cn, fixed, flag, region):
    return {"id": i, "name": name, "cn": cn, "fixed": fixed, "flag": flag,
            "region": region, "zone": f"{region}-b",
            "instance": f"gcp-{i}-proxy", "host": f"{p}-{i}.duckdns.org"}
print(json.dumps([
    node("tw", "台湾 · 台北", "台湾", "台湾-台北", "TW", "asia-east1"),
    node("jp", "日本 · 东京", "日本", "日本-东京", "JP", "asia-northeast1"),
    node("sg", "新加坡", "新加坡", "新加坡", "SG", "asia-southeast1"),
], ensure_ascii=False))
PY
)
fi

save_env() {
  [ "$DRY_RUN" = 1 ] && return 0
  umask 077
  {
    write_kv GCP_PROJECT "$GCP_PROJECT"
    write_kv CF_ACCOUNT_ID "${CF_ACCOUNT_ID:-}"
    write_kv PANEL_HOST "${PANEL_HOST:-}"
    write_kv ACCESS_EMAIL "${ACCESS_EMAIL:-}"
    write_kv ACCESS_TEAM_DOMAIN "${ACCESS_TEAM_DOMAIN:-}"
    write_kv ACCESS_AUD "${ACCESS_AUD:-}"
    write_kv ACCESS_APP_ID "${ACCESS_APP_ID:-}"
    write_kv CF_ACCESS_CLIENT_ID "${CF_ACCESS_CLIENT_ID:-}"
    write_kv CF_ACCESS_CLIENT_SECRET "${CF_ACCESS_CLIENT_SECRET:-}"
    write_kv DDNS_PREFIX "$DDNS_PREFIX"
    write_kv DUCK_TOKEN "${DUCK_TOKEN:-}"
    write_kv MACHINE_TYPE "$MACHINE_TYPE"
    write_kv QUOTA_GIB "$QUOTA_GIB"
    write_kv SNI "$SNI"
    write_kv KV_ID "${KV_ID:-}"
    write_kv NODES_JSON "$NODES_JSON"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}
save_env

NODE_IDS=$(printf '%s' "$NODES_JSON" | python3 -c 'import json,sys;print(" ".join(n["id"] for n in json.load(sys.stdin)))')
info "项目 $GCP_PROJECT · 机型 $MACHINE_TYPE · 节点 $NODE_IDS"

node_meta() { # node_meta <id> → INSTANCE=... ZONE=...
  printf '%s' "$NODES_JSON" | NID="$1" python3 -c '
import json, os, shlex, sys
n = next(x for x in json.load(sys.stdin) if x["id"] == os.environ["NID"])
print("INSTANCE=" + shlex.quote(n["instance"]))
print("ZONE=" + shlex.quote(n["zone"]))
'
}

# ---------- 凭据 ----------
say "主密钥与节点上报鉴权"
rand_hex() { openssl rand -hex "$1" 2>/dev/null || python3 -c "import secrets;print(secrets.token_hex($1))"; }

PANEL_URL=""
[ -n "${PANEL_HOST:-}" ] && PANEL_URL="https://$PANEL_HOST"

if [ -f "$CONFIG_SH" ] && [ "$FORCE" != 1 ]; then
  warn "沿用已有的 $CONFIG_SH（要换主密钥加 --force）"
  # shellcheck disable=SC1090
  . "$CONFIG_SH"
  [ -n "${PANEL_HOST:-}" ] && PANEL_URL="https://$PANEL_HOST"
else
  [ -f "$CONFIG_SH" ] && cp "$CONFIG_SH" "$CONFIG_SH.bak.$(date +%s)" && warn "已备份旧 config.sh"
  MASTER_KEY=$(openssl rand -base64 32 2>/dev/null || python3 -c 'import os,base64;print(base64.b64encode(os.urandom(32)).decode())')
  info "主密钥已生成（AES-256-GCM，只写进 Worker secret）"
fi
[ -n "${MASTER_KEY:-}" ] || die "缺少 MASTER_KEY：删掉 node/config.sh 重跑，或手动 openssl rand -base64 32"

REPORT_TOKEN=${REPORT_TOKEN:-$(rand_hex 16)}

# ---------- GCP 基础资源（API、防火墙、服务账号） ----------
say "GCP：启用 API"
run gcloud services enable compute.googleapis.com iap.googleapis.com --project="$GCP_PROJECT" --quiet

say "GCP：防火墙"
fw_exists() { gcloud compute firewall-rules describe "$1" --project="$GCP_PROJECT" >/dev/null 2>&1; }
if fw_exists proxy-443; then info "proxy-443 已存在"
else run gcloud compute firewall-rules create proxy-443 --project="$GCP_PROJECT" --direction=INGRESS --action=ALLOW --rules=tcp:443 --source-ranges=0.0.0.0/0 --target-tags=proxy-443 --quiet; fi
if fw_exists proxy-ssh-iap; then info "proxy-ssh-iap 已存在"
else run gcloud compute firewall-rules create proxy-ssh-iap --project="$GCP_PROJECT" --direction=INGRESS --action=ALLOW --rules=tcp:22 --source-ranges=35.235.240.0/20 --quiet; fi
warn "如果还留着 default-allow-ssh（全网开 22），建议删掉："
info "gcloud compute firewall-rules delete default-allow-ssh --project=$GCP_PROJECT"

say "GCP：服务账号 + 最小权限角色"
SA_NAME=cf-proxy-panel
SA_EMAIL="$SA_NAME@$GCP_PROJECT.iam.gserviceaccount.com"
if gcloud iam service-accounts describe "$SA_EMAIL" --project="$GCP_PROJECT" >/dev/null 2>&1; then
  info "服务账号已存在"
else
  run gcloud iam service-accounts create "$SA_NAME" --project="$GCP_PROJECT" --display-name="CF proxy panel" --quiet
fi
if gcloud iam roles describe proxyPowerSwitch --project="$GCP_PROJECT" >/dev/null 2>&1; then
  info "自定义角色已存在 → 确保包含 compute.instances.reset 与 compute.zoneOperations.get 权限"
  run gcloud iam roles update proxyPowerSwitch --project="$GCP_PROJECT" \
    --add-permissions=compute.instances.reset,compute.zoneOperations.get --quiet >/dev/null 2>&1 || true
else
  run gcloud iam roles create proxyPowerSwitch --project="$GCP_PROJECT" --title="Proxy power switch" \
    --description="仅允许查看/开机/关机/重启及读取操作状态，供面板 Worker 使用" \
    --permissions=compute.instances.get,compute.instances.start,compute.instances.stop,compute.instances.reset,compute.zoneOperations.get --quiet
fi
run gcloud projects add-iam-policy-binding "$GCP_PROJECT" \
  --member="serviceAccount:$SA_EMAIL" --role="projects/$GCP_PROJECT/roles/proxyPowerSwitch" --condition=None --quiet

# ---------- Cloudflare（先部署 Worker，确保拿到真实 PANEL_HOST 后配置 Zero Trust） ----------
say "Cloudflare：Worker"
cd "$ROOT/worker"
if [ -z "${CF_ACCOUNT_ID:-}" ] && [ "$DRY_RUN" != 1 ]; then
  CF_ACCOUNT_ID=$($WRANGLER whoami --json 2>/dev/null | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["accounts"][0]["id"])' || true)
fi
if [ -z "${CF_ACCOUNT_ID:-}" ]; then
  [ "$DRY_RUN" = 1 ] || die "拿不到 Cloudflare 账号 ID，请在 deploy.env 里填 CF_ACCOUNT_ID"
  CF_ACCOUNT_ID="<unset>"
fi
info "账号 $CF_ACCOUNT_ID"

if [ -z "${KV_ID:-}" ] && [ "$DRY_RUN" != 1 ]; then
  info "创建 KV namespace STATE"
  KV_ID=$($WRANGLER kv namespace create STATE 2>&1 | grep -oE '[0-9a-f]{32}' | head -1 || true)
  [ -n "$KV_ID" ] || die "KV 创建失败，检查 wrangler 权限"
  save_env
fi
info "KV STATE = ${KV_ID:-<dry-run>}"

render_wrangler() {
  CF_ACCOUNT_ID="$CF_ACCOUNT_ID" KV_ID="$KV_ID" GCP_PROJECT="$GCP_PROJECT" \
  QUOTA_GIB="$QUOTA_GIB" VLESS_SNI="$SNI" PANEL_HOST="${PANEL_HOST:-}" \
  ACCESS_TEAM_DOMAIN="${ACCESS_TEAM_DOMAIN:-}" ACCESS_AUD="${ACCESS_AUD:-}" \
  NODES_JSON="$NODES_JSON" \
  python3 "$ROOT/worker/render-wrangler.py" "$WRANGLER_TOML" || die "生成 wrangler.toml 失败"
  chmod 600 "$WRANGLER_TOML" 2>/dev/null || true
}

if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) 生成 wrangler.toml 并 deploy"
else
  render_wrangler
  info "wrangler.toml 已生成（不入库）"

  DEPLOY_OUT=$($WRANGLER deploy 2>&1) || { echo "$DEPLOY_OUT" >&2; die "wrangler deploy 失败"; }
  printf '%s\n' "$DEPLOY_OUT"
  if [ -z "${PANEL_URL:-}" ]; then
    WORKERS_URL=$(printf '%s\n' "$DEPLOY_OUT" | grep -oE 'https://[a-zA-Z0-9._-]+\.workers\.dev' | head -1 || true)
    if [ -n "$WORKERS_URL" ]; then
      PANEL_URL="$WORKERS_URL"
      PANEL_HOST="${WORKERS_URL#https://}"
      save_env
      info "已自动捕获面板地址：$PANEL_URL"
    fi
  fi
fi

# ---------- Cloudflare Zero Trust (Access)：使用 cf CLI 配置 <PANEL_HOST>/admin/* ----------
say "Cloudflare Zero Trust（Access）"
if [ -n "${ACCESS_EMAIL:-}" ] && [ "$HAS_CF_CLI" = 1 ]; then
  if [ "$DRY_RUN" = 1 ]; then
    info "(dry-run) cf zero-trust organizations list → 获取 ACCESS_TEAM_DOMAIN"
    info "(dry-run) cf zero-trust access policies create (allow $ACCESS_EMAIL + non_identity CLI service token)"
    info "(dry-run) cf zero-trust access applications create (${PANEL_HOST:-<panel>}/admin/*)"
    info "(dry-run) 回填 ACCESS_TEAM_DOMAIN + ACCESS_AUD 到 wrangler.toml 并重新 deploy"
  else
    [ -n "${PANEL_HOST:-}" ] || die "配置 Zero Trust 需要确定 PANEL_HOST"
    ORG_JSON=$(cf_json zero-trust organizations list) || die "无法读取 Zero Trust 组织，请先运行 cf auth login 或在 Cloudflare One 初始化组织"
    ACCESS_TEAM_DOMAIN=$(printf '%s' "$ORG_JSON" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("auth_domain",""))')
    [ -n "$ACCESS_TEAM_DOMAIN" ] || die "Zero Trust 组织未配置 auth_domain，请先在 Cloudflare One Dashboard 创建团队域名"
    info "Zero Trust Team Domain: $ACCESS_TEAM_DOMAIN"

    # 1. Reusable Allow policy for user email
    POL_LIST=$(cf_json zero-trust access policies list)
    ALLOW_POL_ID=$(printf '%s' "$POL_LIST" | EMAIL="$ACCESS_EMAIL" python3 -c '
import json, os, sys
email = os.environ["EMAIL"].lower()
for p in json.load(sys.stdin):
    if p.get("reusable") and p.get("decision") == "allow":
        inc = p.get("include") or []
        if len(inc) == 1 and (inc[0].get("email") or {}).get("email", "").lower() == email and not p.get("require") and not p.get("exclude"):
            print(p["id"]); break
')
    if [ -z "$ALLOW_POL_ID" ]; then
      INC_EMAIL=$(EMAIL="$ACCESS_EMAIL" python3 -c 'import json,os;print(json.dumps([{"email":{"email":os.environ["EMAIL"]}}]))')
      CREATED_POL=$(cf_json zero-trust access policies create \
        --name "gcp-proxy-panel: allow $ACCESS_EMAIL" \
        --decision allow \
        --include "$INC_EMAIL")
      ALLOW_POL_ID=$(printf '%s' "$CREATED_POL" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
      info "已创建可复用 Allow 策略：$ALLOW_POL_ID"
    else
      info "复用已有 Allow 策略：$ALLOW_POL_ID"
    fi

    # 2. Dedicated CLI Service Token + Reusable non_identity policy
    SVC_NAME="gcp-proxy-panel-cli"
    SVC_LIST=$(cf_json zero-trust access service-tokens list)
    SVC_ID=$(printf '%s' "$SVC_LIST" | NAME="$SVC_NAME" python3 -c '
import json, os, sys
for t in json.load(sys.stdin):
    if t.get("name") == os.environ["NAME"]:
        print(t["id"]); break
')
    if [ -z "$SVC_ID" ]; then
      SVC_CREATED=$(cf_json zero-trust access service-tokens create --name "$SVC_NAME" --duration 8760h)
      SVC_ID=$(printf '%s' "$SVC_CREATED" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
      CF_ACCESS_CLIENT_ID=$(printf '%s' "$SVC_CREATED" | python3 -c 'import json,sys;print(json.load(sys.stdin)["client_id"])')
      CF_ACCESS_CLIENT_SECRET=$(printf '%s' "$SVC_CREATED" | python3 -c 'import json,sys;print(json.load(sys.stdin)["client_secret"])')
      info "已创建 CLI Service Token：$SVC_NAME（凭据已写入 600 权限本地配置）"
    else
      info "复用已有 Service Token：$SVC_NAME ($SVC_ID)"
    fi

    SVC_POL_ID=$(printf '%s' "$POL_LIST" | SID="$SVC_ID" python3 -c '
import json, os, sys
sid = os.environ["SID"]
for p in json.load(sys.stdin):
    if p.get("reusable") and p.get("decision") == "non_identity":
        for rule in (p.get("include") or []):
            if (rule.get("service_token") or {}).get("token_id") == sid:
                print(p["id"]); sys.exit(0)
')
    if [ -z "$SVC_POL_ID" ]; then
      INC_SVC=$(SID="$SVC_ID" python3 -c 'import json,os;print(json.dumps([{"service_token":{"token_id":os.environ["SID"]}}]))')
      CREATED_SVC_POL=$(cf_json zero-trust access policies create \
        --name "gcp-proxy-panel: CLI service token" \
        --decision non_identity \
        --include "$INC_SVC")
      SVC_POL_ID=$(printf '%s' "$CREATED_SVC_POL" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
      info "已创建可复用 Service Token 策略：$SVC_POL_ID"
    else
      info "复用已有 Service Token 策略：$SVC_POL_ID"
    fi

    # 3. Self-hosted Access application protecting ONLY <PANEL_HOST>/admin/*
    APP_DOMAIN="${PANEL_HOST}/admin/*"
    APP_BODY=$(APP_DOMAIN="$APP_DOMAIN" ALLOW_POL_ID="$ALLOW_POL_ID" SVC_POL_ID="$SVC_POL_ID" python3 -c '
import json, os
d = os.environ["APP_DOMAIN"]
print(json.dumps({
    "name": "GCP Proxy Panel",
    "type": "self_hosted",
    "domain": d,
    "destinations": [{"type": "public", "uri": d}],
    "session_duration": "24h",
    "http_only_cookie_attribute": True,
    "app_launcher_visible": True,
    "policies": [
        {"id": os.environ["ALLOW_POL_ID"], "precedence": 1},
        {"id": os.environ["SVC_POL_ID"], "precedence": 2},
    ],
}))
')
    APPS_JSON=$(cf_json zero-trust access applications list --domain "$APP_DOMAIN" --exact)
    EXISTING_APP=$(printf '%s' "$APPS_JSON" | DOM="$APP_DOMAIN" python3 -c '
import json, os, sys
for a in json.load(sys.stdin):
    if a.get("domain") == os.environ["DOM"]:
        print(a["id"]); break
')
    if [ -n "$EXISTING_APP" ]; then
      APP_RES=$(cf_json zero-trust access applications update "$EXISTING_APP" --body "$APP_BODY")
      info "已更新 Access 应用：$APP_DOMAIN ($EXISTING_APP)"
    else
      APP_RES=$(cf_json zero-trust access applications create --body "$APP_BODY")
      info "已创建 Access 应用：$APP_DOMAIN"
    fi
    ACCESS_APP_ID=$(printf '%s' "$APP_RES" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
    ACCESS_AUD=$(printf '%s' "$APP_RES" | python3 -c 'import json,sys;print(json.load(sys.stdin)["aud"])')
    save_env

    # 重新渲染 wrangler.toml 写入 ACCESS_TEAM_DOMAIN + ACCESS_AUD 并发布
    render_wrangler
    $WRANGLER deploy >/dev/null || die "带 Zero Trust 配置的 wrangler deploy 失败"
    info "Worker 已启用 Zero Trust JWT 强校验（AUD=${ACCESS_AUD:0:12}…）"
  fi
else
  warn "未启用 Cloudflare Zero Trust（缺少 ACCESS_EMAIL 或 cf CLI），回退旧版 DASH_KEY 口令模式"
  DASH_KEY=${DASH_KEY:-$(rand_hex 16)}
fi

say "Cloudflare：secret"
put_secret() {
  if [ "$DRY_RUN" = 1 ]; then printf '   $ wrangler secret put %s  (值已隐藏)\n' "$1"; return; fi
  printf '%s' "$2" | $WRANGLER secret put "$1" >/dev/null
  info "$1 已写入"
}
put_secret MASTER_KEY "$MASTER_KEY"
put_secret REPORT_TOKEN "$REPORT_TOKEN"
put_secret GCP_SA_EMAIL "$SA_EMAIL"
[ -n "${DUCK_TOKEN:-}" ] && put_secret DUCK_TOKEN "$DUCK_TOKEN"
if [ -z "${ACCESS_AUD:-}" ] && [ -n "${DASH_KEY:-}" ]; then
  put_secret DASH_KEY "$DASH_KEY"
fi

say "GCP：服务账号密钥"
if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) 如 Worker 缺少 GCP_SA_KEY（或 --force），则创建 SA key → wrangler secret put GCP_SA_KEY"
else
  HAS_SA_KEY=$($WRANGLER secret list --format json 2>/dev/null \
    | python3 -c 'import json,sys;print("1" if any(x.get("name")=="GCP_SA_KEY" for x in json.load(sys.stdin)) else "0")' 2>/dev/null || echo 0)
  if [ "$HAS_SA_KEY" = "1" ] && [ "$FORCE" != 1 ]; then
    info "GCP_SA_KEY 已存在，跳过新建服务账号私钥（重生成加 --force）"
  else
    KEY_JSON=$(mktemp)
    chmod 600 "$KEY_JSON"
    gcloud iam service-accounts keys create "$KEY_JSON" --iam-account="$SA_EMAIL" \
      --project="$GCP_PROJECT" --quiet >/dev/null
    SA_PEM=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["private_key"])' "$KEY_JSON")
    rm -f "$KEY_JSON"
    put_secret GCP_SA_KEY "$SA_PEM"
  fi
fi

# ---------- 写入本地配置并渲染开机脚本 ----------
cd "$ROOT"
if [ "$DRY_RUN" != 1 ]; then
  umask 077
  {
    echo "# 由 setup.sh 生成，不要提交（.gitignore 已忽略）。重跑会复用这里的值。"
    write_kv MASTER_KEY "$MASTER_KEY"
    write_kv SNI "$SNI"
    write_kv PANEL_URL "${PANEL_URL:-}"
    write_kv ACCESS_TEAM_DOMAIN "${ACCESS_TEAM_DOMAIN:-}"
    write_kv ACCESS_AUD "${ACCESS_AUD:-}"
    write_kv ACCESS_APP_ID "${ACCESS_APP_ID:-}"
    write_kv CF_ACCESS_CLIENT_ID "${CF_ACCESS_CLIENT_ID:-}"
    write_kv CF_ACCESS_CLIENT_SECRET "${CF_ACCESS_CLIENT_SECRET:-}"
    [ -n "${DASH_KEY:-}" ] && write_kv DASH_KEY "$DASH_KEY"
    write_kv REPORT_TOKEN "$REPORT_TOKEN"
    write_kv GCP_PROJECT "$GCP_PROJECT"
    write_kv DUCK_TOKEN "${DUCK_TOKEN:-}"
    write_kv NODES_JSON "$NODES_JSON"
  } > "$CONFIG_SH"
  chmod 600 "$CONFIG_SH"
fi

say "渲染节点开机脚本"
if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) PANEL_URL=${PANEL_URL:-https://<workers.dev>} ./render.sh"
else
  [ -n "${PANEL_URL:-}" ] || die "未能确定面板地址 PANEL_URL，请配置 PANEL_HOST 后重跑"
  ( cd "$ROOT/node" && PANEL_URL="$PANEL_URL" ./render.sh >/dev/null ) || die "render.sh 失败"
  info "node/startup-script.sh 已生成（PANEL_URL=$PANEL_URL）"
fi

# ---------- GCP 节点实例 ----------
say "GCP：节点实例"
for nid in $NODE_IDS; do
  eval "$(node_meta "$nid")"
  MD="report-token=$REPORT_TOKEN,node-id=$nid"
  if gcloud compute instances describe "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" >/dev/null 2>&1; then
    info "$INSTANCE 已存在 → 更新启动脚本与 node-id（下次开机生效，立即生效用 reset）"
    run gcloud compute instances add-metadata "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" \
      --metadata-from-file=startup-script="$ROOT/node/startup-script.sh" \
      --metadata="node-id=$nid" --quiet
    continue
  fi
  run gcloud compute instances create "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" \
    --machine-type="$MACHINE_TYPE" --image-family=debian-12 --image-project=debian-cloud \
    --boot-disk-size=10GB --boot-disk-type=pd-standard \
    --network-interface=network-tier=STANDARD,subnet=default \
    --tags=proxy-443 \
    --metadata-from-file=startup-script="$ROOT/node/startup-script.sh" \
    --metadata="$MD" --quiet
done

# 只留第一台在跑，其余关掉省钱
FIRST_ID=$(printf '%s' "$NODE_IDS" | awk '{print $1}')
for nid in $NODE_IDS; do
  [ "$nid" = "$FIRST_ID" ] && continue
  eval "$(node_meta "$nid")"
  run gcloud compute instances stop "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" --quiet || true
done

# ---------- 收尾 ----------
say "完成"
if [ -n "${PANEL_URL:-}" ]; then
  if [ -n "${ACCESS_AUD:-}" ]; then
    info "面板（Cloudflare Zero Trust）：$PANEL_URL/admin/"
    info "订阅地址：登录面板后点击「首次签发并获取」，Token 将用 MASTER_KEY 加密存进 KV"
  else
    info "面板（旧口令模式）：$PANEL_URL/admin/?k=$DASH_KEY"
    info "订阅地址：登录面板后点击「首次签发并获取」，Token 将用 MASTER_KEY 加密存进 KV"
  fi
fi
info "主密钥：node/config.sh（已 gitignore，别提交）；节点凭据与订阅 Token 均在 KV 密文存储"
[ "$DRY_RUN" = 1 ] && warn "dry-run 结束，没有创建任何资源"
