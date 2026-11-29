#!/bin/bash
# GCP 代理节点切换器：同一时间只开一台，其余关机（关机只收磁盘保管费）
# 用法：./node.sh status | tw | jp | sg | off
#
# 节点清单以 config.sh 里的 NODES_JSON 为准（setup.sh 生成）；没有就用内置三地默认值。
set -uo pipefail
cd "$(dirname "$0")"

if [ -f config.sh ]; then
  # shellcheck disable=SC1091
  . ./config.sh
fi
PROJECT="${GCP_PROJECT:-}"
PANEL_URL="${PANEL_URL:-}"
[ -n "$PROJECT" ] || { echo "缺少 GCP_PROJECT（写进 config.sh 或 export）" >&2; exit 1; }

DEFAULT_NODES='[
 {"id":"tw","zone":"asia-east1-b","instance":"gcp-tw-proxy","host":"gcp-tw.duckdns.org"},
 {"id":"jp","zone":"asia-northeast1-b","instance":"gcp-jp-proxy","host":"gcp-jp.duckdns.org"},
 {"id":"sg","zone":"asia-southeast1-b","instance":"gcp-sg-proxy","host":"gcp-sg.duckdns.org"}
]'
NODES_JSON="${NODES_JSON:-$DEFAULT_NODES}"
export NODES_JSON

# 打印某个节点的字段（instance / zone / host），找不到返回非 0
node_field() {
  python3 - "$1" "$2" <<'PY'
import json, os, sys
nid, field = sys.argv[1], sys.argv[2]
try:
    nodes = json.loads(os.environ["NODES_JSON"])
except Exception:
    sys.exit(3)
for n in nodes:
    if n.get("id") == nid:
        print(n.get(field, ""))
        sys.exit(0)
sys.exit(2)
PY
}

ids() { python3 -c 'import json,os;print(" ".join(n["id"] for n in json.loads(os.environ["NODES_JSON"])))'; }

status() {
  gcloud compute instances list --project="$PROJECT" \
    --format="table(name,zone.basename(),status,machineType.basename(),networkInterfaces[0].accessConfigs[0].natIP)"
}

wait_running() {
  local name="$1" zone="$2"
  for _ in $(seq 1 60); do
    local st
    st=$(gcloud compute instances describe "$name" --project="$PROJECT" --zone="$zone" --format="value(status)")
    [ "$st" = "RUNNING" ] && return 0
    sleep 3
  done
  return 1
}

ip_of() {
  gcloud compute instances describe "$1" --project="$PROJECT" --zone="$2" \
    --format="value(networkInterfaces[0].accessConfigs[0].natIP)"
}

case "${1:-status}" in
  status) status ;;
  off)
    for k in $(ids); do
      gcloud compute instances stop "$(node_field "$k" instance)" --project="$PROJECT" \
        --zone="$(node_field "$k" zone)" --quiet >/dev/null 2>&1
    done
    status ;;
  *)
    target="$1"
    inst=$(node_field "$target" instance || true)
    if [ -z "$inst" ]; then echo "用法: $0 status|$(ids | tr ' ' '|')|off"; exit 1; fi
    for k in $(ids); do
      [ "$k" = "$target" ] && continue
      gcloud compute instances stop "$(node_field "$k" instance)" --project="$PROJECT" \
        --zone="$(node_field "$k" zone)" --quiet >/dev/null 2>&1
    done
    zone=$(node_field "$target" zone); domain=$(node_field "$target" host)
    gcloud compute instances start "$inst" --project="$PROJECT" --zone="$zone" --quiet >/dev/null 2>&1
    wait_running "$inst" "$zone" || { echo "启动超时"; exit 1; }
    ip=$(ip_of "$inst" "$zone")
    echo "已启动 $inst  →  $ip"
    # 等 Worker Cron 把 DDNS 记录同步到新 IP
    now=""
    for _ in $(seq 1 30); do
      now=$(dig +short "$domain" @1.1.1.1 | head -1)
      [ "$now" = "$ip" ] && break
      sleep 3
    done
    if [ "$now" = "$ip" ]; then echo "DDNS 已同步：$domain → $ip"; else echo "DDNS 还没同步（$domain → ${now:-空}），稍等或再跑一次 ./node.sh status"; fi
    if [ -n "${PANEL_URL:-}" ]; then
      echo "面板：$PANEL_URL/（节点链接、订阅地址、密钥轮换都在这里）"
      [ -n "${SUB_TOKEN:-}" ] && echo "订阅：$PANEL_URL/sub/$SUB_TOKEN"
    fi
    ;;
esac
