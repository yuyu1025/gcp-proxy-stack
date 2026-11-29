#!/bin/bash
# 在节点上做的端到端自检脚本（不含密钥，直接读节点本地配置与公钥文件）。
# 用法：gcloud compute ssh <inst> --zone=<zone> --tunnel-through-iap --command="sudo bash -s" < test-node.template.sh
set -euo pipefail

TMP_CFG=$(mktemp /tmp/sb-test-XXXXXX.json)
TMP_LOG=$(mktemp /tmp/sb-test-XXXXXX.log)
CPID=""
cleanup() {
  [ -n "$CPID" ] && kill "$CPID" 2>/dev/null || true
  rm -f "$TMP_CFG" "$TMP_LOG"
}
trap cleanup EXIT

echo "== version =="; sing-box version | head -3
echo "== bbr =="; sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc
echo "== config check =="; sing-box check -c /etc/sing-box/config.json && echo CONFIG_OK

UUID=$(jq -r '.inbounds[0].users[0].uuid' /etc/sing-box/config.json)
SNI=$(jq -r '.inbounds[0].tls.server_name' /etc/sing-box/config.json)
SID=$(jq -r '.inbounds[0].tls.reality.short_id[0]' /etc/sing-box/config.json)
PBK=$(jq -r '.pbk // empty' /etc/sing-box/reality.key 2>/dev/null || true)
GEN=$(cat /etc/sing-box/cred.gen 2>/dev/null || echo "?")
echo "== cred gen: $GEN | short_id: $SID | pbk: ${PBK:0:8}… =="

jq -n --arg u "$UUID" --arg s "$SNI" --arg p "$PBK" --arg i "$SID" '{
  log: { level: "error" },
  inbounds: [{ type: "socks", tag: "socks-in", listen: "127.0.0.1", listen_port: 11080 }],
  outbounds: [{
    type: "vless", tag: "proxy", server: "127.0.0.1", server_port: 443,
    uuid: $u, flow: "xtls-rprx-vision",
    tls: { enabled: true, server_name: $s, utls: { enabled: true, fingerprint: "chrome" },
           reality: { enabled: true, public_key: $p, short_id: $i } }
  }]
}' > "$TMP_CFG"

sing-box run -c "$TMP_CFG" > "$TMP_LOG" 2>&1 &
CPID=$!
sleep 4
echo "== through-proxy test =="
curl -s --max-time 20 --socks5-hostname 127.0.0.1:11080 https://ipinfo.io/json | head -20 || echo CURL_FAIL
echo
echo "== direct egress ip =="; curl -s --max-time 10 https://ipinfo.io/ip
echo
echo "== client log =="; tail -5 "$TMP_LOG"
