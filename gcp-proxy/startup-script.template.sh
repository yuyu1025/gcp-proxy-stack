#!/bin/bash
# GCP proxy node bootstrap: sing-box VLESS+Vision+Reality, BBR, optional DuckDNS
#
# ⚠️ 这是模板，不是可执行文件。凭据由 render.sh 从 config.sh 填进来，生成 startup-script.sh。
#    直接跑模板会因为没有 UUID / Reality 私钥而失败。
exec > /var/log/proxy-setup.log 2>&1
set -x

UUID="__UUID__"
PRIV_KEY="__PRIV_KEY__"
SHORT_ID="__SHORT_ID__"
SNI="__SNI__"

meta() { curl -s -f -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }

# ---------- 1. BBR ----------
cat > /etc/sysctl.d/99-bbr.conf <<'EOF'
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
net.ipv4.tcp_fastopen=3
net.ipv4.tcp_slow_start_after_idle=0
EOF
sysctl --system

# ---------- 2. sing-box ----------
if ! command -v sing-box >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y curl ca-certificates jq
  VER=$(curl -s --retry 3 --max-time 30 https://api.github.com/repos/SagerNet/sing-box/releases/latest | jq -r .tag_name)
  if [ -z "$VER" ] || [ "$VER" = "null" ]; then
    curl -fsSL https://sing-box.app/install.sh | sh
  else
    V=${VER#v}
    cd /tmp
    curl -fsSL --retry 3 -o sb.deb "https://github.com/SagerNet/sing-box/releases/download/${VER}/sing-box_${V}_linux_amd64.deb" \
      && dpkg -i sb.deb || { curl -fsSL https://sing-box.app/install.sh | sh; }
  fi
fi

# ---------- 3. config ----------
mkdir -p /etc/sing-box
cat > /etc/sing-box/config.json <<EOF
{
  "log": { "level": "warn", "timestamp": true },
  "inbounds": [
    {
      "type": "vless",
      "tag": "vless-in",
      "listen": "0.0.0.0",
      "listen_port": 443,
      "users": [
        { "uuid": "${UUID}", "flow": "xtls-rprx-vision" }
      ],
      "tls": {
        "enabled": true,
        "server_name": "${SNI}",
        "reality": {
          "enabled": true,
          "handshake": { "server": "${SNI}", "server_port": 443 },
          "private_key": "${PRIV_KEY}",
          "short_id": ["${SHORT_ID}"]
        }
      }
    }
  ],
  "outbounds": [
    { "type": "direct", "tag": "direct" },
    { "type": "block", "tag": "block" }
  ]
}
EOF

systemctl enable sing-box
systemctl restart sing-box
sleep 3
systemctl is-active sing-box

# ---------- 4. optional DuckDNS ----------
DDNS_DOMAIN=$(meta ddns-domain || true)
DDNS_TOKEN=$(meta ddns-token || true)
if [ -n "$DDNS_DOMAIN" ] && [ -n "$DDNS_TOKEN" ]; then
  mkdir -p /usr/local/bin
  cat > /usr/local/bin/ddns-update.sh <<EOF
#!/bin/bash
EXT_IP=\$(curl -s -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)
[ -z "\$EXT_IP" ] && exit 0
curl -s "https://www.duckdns.org/update?domains=${DDNS_DOMAIN}&token=${DDNS_TOKEN}&ip=\$EXT_IP" > /var/log/ddns-update.log 2>&1
EOF
  chmod +x /usr/local/bin/ddns-update.sh
  cat > /etc/systemd/system/ddns.service <<'EOF'
[Unit]
Description=DuckDNS update
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/ddns-update.sh

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now ddns.service
fi

# ---------- 5. traffic reporter (installed from Cloudflare Worker) ----------
if curl -fsSL --retry 3 --max-time 30 https://gcp.example.com/agent.sh -o /usr/local/bin/proxy-traffic-install.sh; then
  bash /usr/local/bin/proxy-traffic-install.sh
else
  echo "traffic reporter install skipped (panel unreachable)"
fi

# ---------- 6. 就绪回报（面板据此在"新机就绪后"再关旧机） ----------
REPORT_TOKEN=$(meta report-token || true)
INST_NAME=$(curl -s -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/name" || true)
NODE_ID=$(printf '%s' "$INST_NAME" | sed -E 's/^gcp-//; s/-proxy$//')
if [ -n "$REPORT_TOKEN" ] && [ -n "$NODE_ID" ]; then
  curl -fsS --max-time 15 -X POST https://gcp.example.com/api/ready \
    -H "authorization: Bearer $REPORT_TOKEN" -H 'content-type: application/json' \
    -d "{\"node\":\"$NODE_ID\"}" || true
fi

echo "BOOTSTRAP_DONE"
