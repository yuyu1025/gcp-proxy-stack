#!/bin/bash
# 一条命令把这套东西装到自己的账号里：GCP 三台节点 + Cloudflare Worker 控制台。
#
#   ./setup.sh                 # 交互式，输入会记到 deploy.env，重跑会复用
#   ./setup.sh --dry-run       # 只打印要执行的命令，不建任何资源、不写任何文件
#   ./setup.sh --force         # 重新生成主密钥（会备份旧的 config.sh）
#
# 前置：装好 gcloud / node(npx) / curl，并分别跑过 `gcloud auth login`、`npx wrangler login`。
# 幂等：已存在的防火墙规则、服务账号、角色、实例、KV 都会跳过，可以反复执行。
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

# ---------- 前置检查 ----------
say "检查环境"
for c in gcloud node curl python3; do command -v "$c" >/dev/null || die "缺少 $c"; done
gcloud auth list --filter=status:ACTIVE --format="value(account)" | grep -q . || die "先跑 gcloud auth login"
info "gcloud: $(gcloud auth list --filter=status:ACTIVE --format=value(account) | head -1)"
WRANGLER="npx --yes wrangler@4"
if [ "$DRY_RUN" = 1 ]; then
  info "wrangler: (dry-run 不检查登录)"
else
  $WRANGLER whoami >/dev/null 2>&1 || die "先跑 npx wrangler login"
fi

# ---------- 参数 ----------
[ -f "$ENV_FILE" ] && . "$ENV_FILE"

ask() { # ask 变量名 "提示" 默认值  —— deploy.env 里已有值就直接用
  local var=$1 prompt=$2 def=${3:-} cur
  if [ -n "${!var:-}" ]; then return 0; fi
  if [ ! -t 0 ]; then eval "$var=\$def"; return 0; fi
  if [ -n "$def" ]; then read -r -p "   $prompt [$def]: " cur; cur=${cur:-$def}
  else read -r -p "   $prompt: " cur; fi
  eval "$var=\$cur"
}

say "部署参数（回车用中括号里的默认值）"
ask GCP_PROJECT "GCP 项目 ID" "$(gcloud config get-value project 2>/dev/null | grep -v '^(unset)' || true)"
[ -n "${GCP_PROJECT:-}" ] || die "GCP_PROJECT 不能为空"
ask CF_ACCOUNT_ID "Cloudflare 账号 ID（留空自动读）" ""
ask PANEL_HOST "面板域名（CF 托管，如 gcp.example.com；留空只用 workers.dev）" ""
ask DDNS_PREFIX "DuckDNS 前缀（如 my-gcp → gcp-tw.duckdns.org）" "my-gcp"
ask DUCK_TOKEN "DuckDNS token（留空则节点不自动更新 DNS）" ""
ask MACHINE_TYPE "机型" "e2-micro"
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

if [ "$DRY_RUN" != 1 ]; then
  umask 077
  {
    echo "GCP_PROJECT='$GCP_PROJECT'"
    echo "CF_ACCOUNT_ID='${CF_ACCOUNT_ID:-}'"
    echo "PANEL_HOST='${PANEL_HOST:-}'"
    echo "DDNS_PREFIX='$DDNS_PREFIX'"
    echo "DUCK_TOKEN='${DUCK_TOKEN:-}'"
    echo "MACHINE_TYPE='$MACHINE_TYPE'"
    echo "QUOTA_GIB='$QUOTA_GIB'"
    echo "SNI='$SNI'"
    echo "KV_ID='${KV_ID:-}'"
    echo "NODES_JSON='$NODES_JSON'"
  } > "$ENV_FILE"
fi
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
say "主密钥"
rand_hex() { openssl rand -hex "$1" 2>/dev/null || python3 -c "import secrets;print(secrets.token_hex($1))"; }

PANEL_URL=""
[ -n "${PANEL_HOST:-}" ] && PANEL_URL="https://$PANEL_HOST"

if [ -f "$CONFIG_SH" ] && [ "$FORCE" != 1 ]; then
  warn "沿用已有的 $CONFIG_SH（要换主密钥加 --force）"
  # shellcheck disable=SC1091
  . "$CONFIG_SH"
  [ -n "${PANEL_HOST:-}" ] && PANEL_URL="https://$PANEL_HOST"
  DASH_KEY=${DASH_KEY:-$(rand_hex 16)}
else
  [ -f "$CONFIG_SH" ] && cp "$CONFIG_SH" "$CONFIG_SH.bak.$(date +%s)" && warn "已备份旧 config.sh"
  MASTER_KEY=$(openssl rand -base64 32 2>/dev/null || python3 -c 'import os,base64;print(base64.b64encode(os.urandom(32)).decode())')
  DASH_KEY=$(rand_hex 16)
  info "主密钥已生成（AES-256-GCM，只写进 Worker secret）"
fi
[ -n "${MASTER_KEY:-}" ] || die "缺少 MASTER_KEY：删掉 node/config.sh 重跑，或手动 openssl rand -base64 32"

SUB_TOKEN=${SUB_TOKEN:-$(rand_hex 16)}
REPORT_TOKEN=${REPORT_TOKEN:-$(rand_hex 16)}

if [ "$DRY_RUN" != 1 ]; then
  umask 077
  cat > "$CONFIG_SH" <<EOF
# 由 setup.sh 生成，不要提交（.gitignore 已忽略）。重跑会复用这里的值。
MASTER_KEY="$MASTER_KEY"
SNI="$SNI"
PANEL_URL="${PANEL_URL:-}"
DASH_KEY="$DASH_KEY"
SUB_TOKEN="$SUB_TOKEN"
REPORT_TOKEN="$REPORT_TOKEN"
GCP_PROJECT="$GCP_PROJECT"
DUCK_TOKEN="${DUCK_TOKEN:-}"
NODES_JSON='$NODES_JSON'
EOF
  chmod 600 "$CONFIG_SH"
fi

# ---------- 渲染 ----------
say "渲染节点开机脚本"
RENDER_URL="${PANEL_URL:-https://placeholder.invalid}"
if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) PANEL_URL=$RENDER_URL ./render.sh"
else
  ( cd node && PANEL_URL="$RENDER_URL" ./render.sh >/dev/null ) || die "render.sh 失败"
  info "node/startup-script.sh 已生成"
fi

# ---------- GCP ----------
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
  info "自定义角色已存在"
else
  run gcloud iam roles create proxyPowerSwitch --project="$GCP_PROJECT" --title="Proxy power switch" \
    --description="仅允许查看/开机/关机，供面板 Worker 使用" \
    --permissions=compute.instances.get,compute.instances.start,compute.instances.stop --quiet
fi
run gcloud projects add-iam-policy-binding "$GCP_PROJECT" \
  --member="serviceAccount:$SA_EMAIL" --role="projects/$GCP_PROJECT/roles/proxyPowerSwitch" --condition=None --quiet

say "GCP：节点实例"
for nid in $NODE_IDS; do
  eval "$(node_meta "$nid")"
  MD="report-token=$REPORT_TOKEN"
  if gcloud compute instances describe "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" >/dev/null 2>&1; then
    info "$INSTANCE 已存在 → 更新启动脚本（下次开机生效，立即生效用 reset）"
    run gcloud compute instances add-metadata "$INSTANCE" --project="$GCP_PROJECT" --zone="$ZONE" \
      --metadata-from-file=startup-script="$ROOT/node/startup-script.sh" --quiet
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

# ---------- Cloudflare ----------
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
  printf "KV_ID='%s'\n" "$KV_ID" >> "$ENV_FILE"
fi
info "KV STATE = ${KV_ID:-<dry-run>}"

if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) 生成 wrangler.toml 并 deploy"
else
  CF_ACCOUNT_ID="$CF_ACCOUNT_ID" KV_ID="${KV_ID:-}" GCP_PROJECT="$GCP_PROJECT" \
  QUOTA_GIB="$QUOTA_GIB" SNI="$SNI" PANEL_HOST="${PANEL_HOST:-}" NODES_JSON="$NODES_JSON" \
  python3 - "$WRANGLER_TOML" <<'PY'
import json, os, sys
e = os.environ
nodes = json.loads(e["NODES_JSON"])
parts = [
    'name = "gcp-proxy-panel"',
    'main = "src/index.js"',
    'compatibility_date = "2026-11-01"',
    f'account_id = "{e["CF_ACCOUNT_ID"]}"',
    'workers_dev = true',
    '',
    '[[rules]]',
    'type = "Text"',
    'globs = ["**/*.sh"]',
    'fallthrough = true',
    '',
    '[observability]',
    'enabled = true',
    '',
    '[triggers]',
    'crons = ["* * * * *"]',
    '',
    '[[kv_namespaces]]',
    'binding = "STATE"',
    f'id = "{e["KV_ID"]}"',
    '',
    '[vars]',
    f'GCP_PROJECT = "{e["GCP_PROJECT"]}"',
    f'QUOTA_GIB = "{e["QUOTA_GIB"]}"',
    f'VLESS_SNI = "{e["SNI"]}"',
    "NODES_JSON = '''",
    json.dumps(nodes, ensure_ascii=False),
    "'''",
]
if e["PANEL_HOST"]:
    parts += ['', '[[routes]]', f'pattern = "{e["PANEL_HOST"]}"', 'custom_domain = true']
open(sys.argv[1], "w").write("\n".join(parts) + "\n")
PY
  info "wrangler.toml 已生成"
fi

run $WRANGLER deploy

say "Cloudflare：secret"
put_secret() {
  if [ "$DRY_RUN" = 1 ]; then printf '   $ wrangler secret put %s  (值已隐藏)\n' "$1"; return; fi
  printf '%s' "$2" | $WRANGLER secret put "$1" >/dev/null
  info "$1 已写入"
}
put_secret MASTER_KEY "$MASTER_KEY"
put_secret DASH_KEY "$DASH_KEY"
put_secret SUB_TOKEN "$SUB_TOKEN"
put_secret REPORT_TOKEN "$REPORT_TOKEN"
put_secret GCP_SA_EMAIL "$SA_EMAIL"

say "GCP：服务账号密钥"
if [ "$DRY_RUN" = 1 ]; then
  info "(dry-run) 创建 SA key → wrangler secret put GCP_SA_KEY"
else
  KEY_JSON=$(mktemp)
  gcloud iam service-accounts keys create "$KEY_JSON" --iam-account="$SA_EMAIL" \
    --project="$GCP_PROJECT" --quiet >/dev/null
  SA_PEM=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["private_key"])' "$KEY_JSON")
  rm -f "$KEY_JSON"
  put_secret GCP_SA_KEY "$SA_PEM"
fi

# ---------- 收尾 ----------
say "完成"
if [ -z "${PANEL_HOST:-}" ]; then
  warn "没有自定义域名：从上面 deploy 输出里找 https://*.workers.dev，填进 deploy.env 的 PANEL_HOST，再跑一次本脚本（节点会重新渲染上报地址）"
else
  info "面板：$PANEL_URL/?k=$DASH_KEY"
  info "订阅：$PANEL_URL/sub/$SUB_TOKEN"
  info "按上面地址访问一次，之后 cookie 记住 30 天"
fi
info "主密钥：node/config.sh（已 gitignore，别提交）；节点凭据在面板的"密钥库"里"
[ "$DRY_RUN" = 1 ] && warn "dry-run 结束，没有创建任何资源"
