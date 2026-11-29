#!/bin/bash
# 在节点上做的端到端自检（模板）。由 render.sh 生成 test-node.sh。
# 凭据从节点本地的配置与密钥文件读，不需要再从外面传私钥进来。
# 用法：gcloud compute ssh <inst> --zone=<zone> --tunnel-through-iap --command="sudo bash -s" < test-node.sh
set -e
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
}' > /tmp/client.json

sing-box run -c /tmp/client.json > /tmp/client.log 2>&1 &
CPID=$!
sleep 4
echo "== through-proxy test =="
curl -s --max-time 20 --socks5-hostname 127.0.0.1:11080 https://ipinfo.io/json | head -20 || echo CURL_FAIL
echo
echo "== direct egress ip =="; curl -s --max-time 10 https://ipinfo.io/ip
kill $CPID 2>/dev/null
echo "== client log =="; tail -5 /tmp/client.log
