// 节点侧流量上报器安装脚本（installer 由 Worker 下发，不含任何密钥）
const REPORT_URL = "https://gcp.example.com/api/report";

export const AGENT_SH = `#!/bin/bash
# 由 gcp.example.com 下发的流量上报器安装脚本
set -euo pipefail

META="http://metadata.google.internal/computeMetadata/v1/instance"
meta() { curl -s -f -H "Metadata-Flavor: Google" "$META/$1" 2>/dev/null || true; }

NAME=$(meta name)
NODE=$(printf '%s' "$NAME" | sed -E 's/^gcp-//; s/-proxy$//')
TOKEN=$(meta attributes/report-token)
URL="${REPORT_URL}"

if [ -z "$NODE" ] || [ -z "$TOKEN" ]; then
  echo "missing instance name or report-token metadata" >&2
  exit 1
fi

cat > /etc/proxy-traffic.conf <<EOF
REPORT_URL="$URL"
REPORT_TOKEN="$TOKEN"
NODE_ID="$NODE"
EOF
chmod 600 /etc/proxy-traffic.conf

cat > /usr/local/bin/traffic-report.sh <<'EOS'
#!/bin/bash
set -u
[ -r /etc/proxy-traffic.conf ] && . /etc/proxy-traffic.conf
[ -z "\${REPORT_URL:-}" ] && exit 0

STATE=/var/lib/proxy-traffic/counter
mkdir -p /var/lib/proxy-traffic

IFACE=\$(ip route get 1.1.1.1 2>/dev/null | awk '{print \$5; exit}')
[ -z "\${IFACE:-}" ] && IFACE=eth0
CUR=\$(cat "/sys/class/net/\$IFACE/statistics/tx_bytes" 2>/dev/null || echo 0)

MONTH=\$(date -u +%Y-%m)
OLD_MONTH=""; TOTAL=0; LAST=0
if [ -r "\$STATE" ]; then read -r OLD_MONTH TOTAL LAST < "\$STATE" || true; fi
case "\$TOTAL" in ''|*[!0-9]*) TOTAL=0 ;; esac
case "\$LAST" in ''|*[!0-9]*) LAST=0 ;; esac
[ "\$OLD_MONTH" != "\$MONTH" ] && TOTAL=0 && LAST=0

if [ "\$CUR" -ge "\$LAST" ]; then TOTAL=\$((TOTAL + CUR - LAST)); else TOTAL=\$((TOTAL + CUR)); fi
printf '%s %s %s\\n' "\$MONTH" "\$TOTAL" "\$CUR" > "\$STATE"

curl -fsS --max-time 20 -X POST "\$REPORT_URL" \\
  -H "authorization: Bearer \$REPORT_TOKEN" \\
  -H 'content-type: application/json' \\
  -d "{\\"node\\":\\"\$NODE_ID\\",\\"month\\":\\"\$MONTH\\",\\"bytes\\":\$TOTAL}" >/dev/null 2>&1 || true
EOS
chmod +x /usr/local/bin/traffic-report.sh

cat > /etc/systemd/system/proxy-traffic.service <<'EOS'
[Unit]
Description=Report proxy egress to Cloudflare panel
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/traffic-report.sh
EOS

cat > /etc/systemd/system/proxy-traffic.timer <<'EOS'
[Unit]
Description=Periodic proxy egress reporting

[Timer]
OnBootSec=90s
OnUnitActiveSec=5min
AccuracySec=30s
Unit=proxy-traffic.service

[Install]
WantedBy=timers.target
EOS

systemctl daemon-reload
systemctl enable --now proxy-traffic.timer
systemctl start proxy-traffic.service || true
echo "traffic reporter installed for node: $NODE"
`;
