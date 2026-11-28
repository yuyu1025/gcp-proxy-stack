#!/bin/bash
# GCP 代理节点切换器：同一时间只开一台，其余关机（关机只收磁盘保管费）
# 用法：./node.sh status | tw | jp | sg | off
set -uo pipefail

PROJECT="<gcp-project-id>"
declare -A ZONE=([tw]="asia-east1-b" [jp]="asia-northeast1-b" [sg]="asia-southeast1-b")
declare -A INST=([tw]="gcp-tw-proxy" [jp]="gcp-jp-proxy" [sg]="gcp-sg-proxy")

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
    for k in tw jp sg; do
      gcloud compute instances stop "${INST[$k]}" --project="$PROJECT" --zone="${ZONE[$k]}" --quiet >/dev/null 2>&1
    done
    status ;;
  tw|jp|sg)
    target="$1"
    for k in tw jp sg; do
      [ "$k" = "$target" ] && continue
      gcloud compute instances stop "${INST[$k]}" --project="$PROJECT" --zone="${ZONE[$k]}" --quiet >/dev/null 2>&1
    done
    gcloud compute instances start "${INST[$target]}" --project="$PROJECT" --zone="${ZONE[$target]}" --quiet >/dev/null 2>&1
    wait_running "${INST[$target]}" "${ZONE[$target]}" || { echo "启动超时"; exit 1; }
    ip=$(ip_of "${INST[$target]}" "${ZONE[$target]}")
    echo "已启动 ${INST[$target]}  →  $ip"
    # 等节点开机脚本把 DuckDNS 记录改成新 IP
    domain="my-gcp-${target}.duckdns.org"
    for _ in $(seq 1 30); do
      now=$(dig +short "$domain" @1.1.1.1 | head -1)
      [ "$now" = "$ip" ] && break
      sleep 3
    done
    if [ "$now" = "$ip" ]; then echo "DDNS 已同步：$domain → $ip"; else echo "DDNS 还没同步（$domain → ${now:-空}），稍等或再跑一次 ./node.sh status"; fi
    python3 "$(dirname "$0")/make-link.py"
    ;;
  *) echo "用法: $0 status|tw|jp|sg|off"; exit 1 ;;
esac
