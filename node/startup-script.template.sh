#!/bin/bash
# GCP proxy node bootstrap: sing-box VLESS+Vision+Reality + BBR，凭据由面板下发
#
# ⚠️ 这是模板，不是可执行文件。render.sh 会把 __PANEL_URL__ 填成你的 Worker 地址，
#    生成 startup-script.sh。脚本里不再包含任何密钥：
#      · UUID / short_id 开机时向 Worker 取
#      · Reality 密钥对由节点本地 `sing-box generate reality-keypair` 生成，私钥只留在本机
#      · DuckDNS 由 Worker 按 GCP 实际公网 IP 维护
exec > /var/log/proxy-setup.log 2>&1
set -x

PANEL_URL="__PANEL_URL__"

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
mkdir -p /etc/sing-box

# ---------- 3. 节点代理：取凭据、生成密钥对、写配置、起服务、上报流量 ----------
if curl -fsSL --retry 3 --max-time 30 "${PANEL_URL}/agent.sh" -o /usr/local/bin/proxy-agent-install.sh; then
  bash /usr/local/bin/proxy-agent-install.sh "$PANEL_URL" || echo "agent install failed"
  if ! systemctl is-active --quiet sing-box && [ -s /etc/sing-box/config.json ]; then
    systemctl enable --now sing-box 2>/dev/null || true
    sleep 2
  fi
  systemctl is-active sing-box || true
else
  echo "agent install skipped (panel unreachable)"
fi

# ---------- 4. 就绪回报（面板据此在"新机就绪后"再关旧机） ----------
REPORT_TOKEN=$(meta report-token || true)
NODE_ID=$(meta node-id || true)
if [ -z "$NODE_ID" ]; then
  INST_NAME=$(curl -s -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/name" || true)
  NODE_ID=$(printf '%s' "$INST_NAME" | sed -E 's/^gcp-//; s/-proxy$//')
fi

if systemctl is-active --quiet sing-box; then
  if [ -n "$REPORT_TOKEN" ] && [ -n "$NODE_ID" ]; then
    READY_BODY=$(jq -n --arg node "$NODE_ID" '{node:$node}')
    curl -fsS --max-time 15 -X POST "${PANEL_URL}/api/ready" \
      -H "authorization: Bearer $REPORT_TOKEN" -H 'content-type: application/json' \
      -d "$READY_BODY" || true
  fi
  echo "BOOTSTRAP_DONE"
else
  echo "BOOTSTRAP_INCOMPLETE (sing-box not active)"
fi
