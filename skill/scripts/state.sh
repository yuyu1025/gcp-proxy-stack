#!/bin/bash
# 部署状态账本：全链路每一步的产出都落在这里，中途断了可以接着做。
#
#   state.sh init                     建账本（~/.gcp-proxy-stack/state.env，600）
#   state.sh import [仓库目录]         从 deploy.env + node/config.sh 导入已有部署
#   state.sh set KEY=VALUE ...        写字段
#   state.sh get KEY                  读字段
#   state.sh show [--secrets]         打印账本（默认打码）
#   state.sh stages                   看六个阶段走到哪了
#   state.sh path                     账本路径
set -uo pipefail

FILE="${GCP_PROXY_STATE:-$HOME/.gcp-proxy-stack/state.env}"

# 打码的字段
SENSITIVE=" DASH_KEY SUB_TOKEN DDNS_TOKEN CF_API_TOKEN CF_ACCESS_CLIENT_SECRET "
# 打印顺序（也是允许的字段清单）
FIELDS="STAGE_CREDIT STAGE_GCP STAGE_DUCK STAGE_CF STAGE_DEPLOY STAGE_VERIFY
        GCP_ACCOUNT GCP_PROJECT BILLING_ACCOUNT CREDIT_MONTHLY TRIAL_CREDIT
        MACHINE_TYPE DDNS_PREFIX DDNS_TOKEN CF_ACCOUNT_ID CF_EMAIL PANEL_HOST KV_ID
        PANEL_URL ACCESS_EMAIL ACCESS_TEAM_DOMAIN ACCESS_AUD ACCESS_APP_ID
        CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET DASH_KEY SUB_TOKEN NODES_JSON LAST_VERIFY NOTE"

ensure() {
  mkdir -p "$(dirname "$FILE")"
  [ -f "$FILE" ] || : > "$FILE"
  chmod 600 "$FILE" 2>/dev/null || true
}

setv() {
  local k=$1 v=$2 tmp
  case "$k" in
    *[!A-Z0-9_]*) echo "字段名只能是大写字母、数字、下划线：$k" >&2; return 1 ;;
  esac
  ensure
  tmp=$(mktemp)
  awk -v key="$k" 'index($0, key "=") != 1' "$FILE" > "$tmp" 2>/dev/null || :
  printf '%s=%q\n' "$k" "$v" >> "$tmp"
  mv "$tmp" "$FILE"
  chmod 600 "$FILE"
}

getv() {
  [ -f "$FILE" ] || return 0
  # shellcheck disable=SC1090
  ( set +u; . "$FILE"; eval "printf '%s' \"\${$1-}\"" )
}

mask() {
  local s=$1 n=${#1}
  if [ "$n" -le 6 ]; then printf '******'; else printf '%s…%s（%d 位）' "${s:0:2}" "${s: -2}" "$n"; fi
}

show() {
  local want_secrets=${1:-} k v
  if [ ! -f "$FILE" ]; then echo "账本不存在：$FILE（先 state.sh init）" >&2; return 1; fi
  printf '账本 %s\n' "$FILE"
  for k in $FIELDS; do
    v=$(getv "$k")
    [ -n "$v" ] || continue
    case " $SENSITIVE " in
      *" $k "*) [ "$want_secrets" = "--secrets" ] || v=$(mask "$v") ;;
    esac
    printf '  %-16s %s\n' "$k" "$v"
  done
}

stages() {
  local pair label key v
  printf '%-14s %s\n' '阶段' '状态'
  for pair in \
    "赠金与结算:STAGE_CREDIT" \
    "GCP 项目与 API:STAGE_GCP" \
    "DuckDNS:STAGE_DUCK" \
    "Cloudflare:STAGE_CF" \
    "部署 Worker/节点:STAGE_DEPLOY" \
    "端到端验收:STAGE_VERIFY"; do
    label=${pair%%:*}; key=${pair##*:}
    v=$(getv "$key")
    printf '%-14s %s\n' "$label" "${v:-todo}"
  done
}

import_cmd() {
  local repo=${1:-$(cd "$(dirname "$0")/../.." && pwd)}
  local envfile="$repo/deploy.env" cfg="$repo/node/config.sh"
  local did=0
  [ -f "$envfile" ] || [ -f "$cfg" ] || { echo "在 $repo 下没找到 deploy.env 或 node/config.sh" >&2; return 1; }
  # 两个文件都是纯 shell 赋值，直接读进环境（不执行命令）
  # shellcheck disable=SC1090
  { [ -f "$envfile" ] && . "$envfile"; } || true
  # shellcheck disable=SC1090
  { [ -f "$cfg" ] && . "$cfg"; } || true

  add() { [ -n "${2:-}" ] && { setv "$1" "$2"; did=1; }; }
  add GCP_PROJECT "${GCP_PROJECT:-}"
  add MACHINE_TYPE "${MACHINE_TYPE:-}"
  add PANEL_HOST "${PANEL_HOST:-}"
  add DDNS_PREFIX "${DDNS_PREFIX:-}"
  add KV_ID "${KV_ID:-}"
  if [ -n "${PANEL_URL:-}" ]; then
    add PANEL_URL "$PANEL_URL"
  elif [ -n "${PANEL_HOST:-}" ]; then
    add PANEL_URL "https://${PANEL_HOST}"
  fi
  add ACCESS_EMAIL "${ACCESS_EMAIL:-}"
  add ACCESS_TEAM_DOMAIN "${ACCESS_TEAM_DOMAIN:-}"
  add ACCESS_AUD "${ACCESS_AUD:-}"
  add ACCESS_APP_ID "${ACCESS_APP_ID:-}"
  add CF_ACCESS_CLIENT_ID "${CF_ACCESS_CLIENT_ID:-}"
  add CF_ACCESS_CLIENT_SECRET "${CF_ACCESS_CLIENT_SECRET:-}"
  add DASH_KEY "${DASH_KEY:-}"
  add SUB_TOKEN "${SUB_TOKEN:-}"
  add DDNS_TOKEN "${DUCK_TOKEN:-}"
  add NODES_JSON "${NODES_JSON:-}"
  [ "$did" = 1 ] || { echo "文件里没有可导入的字段" >&2; return 1; }
  echo "已从 $repo 导入；敏感字段用 state.sh show --secrets 查看"
}

case "${1:-}" in
  init)   ensure; echo "账本：$FILE" ;;
  path)   echo "$FILE" ;;
  import) shift; import_cmd "${1:-}" ;;
  set)
    shift
    [ $# -gt 0 ] || { echo "用法：state.sh set KEY=VALUE ..." >&2; exit 1; }
    for kv in "$@"; do
      case "$kv" in
        *=*) setv "${kv%%=*}" "${kv#*=}" ;;
        *) echo "跳过（不是 KEY=VALUE）：$kv" >&2 ;;
      esac
    done
    echo "已写入 $# 个字段" ;;
  get)    shift; getv "${1:?用法：state.sh get KEY}" ;;
  show)   shift; show "${1:-}" ;;
  stages) stages ;;
  ""|-h|--help)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) echo "未知命令：$1（state.sh --help）" >&2; exit 1 ;;
esac
