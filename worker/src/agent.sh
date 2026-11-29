#!/bin/bash
# 节点代理安装器 —— 由面板下发：
#   curl -fsSL https://你的面板域名/agent.sh | sudo bash
#   或：bash install.sh https://你的面板域名
# 装两件事：流量上报 + 凭据同步（UUID/short_id 从面板取，Reality 密钥对在节点本地生成并保存）
set -euo pipefail

PANEL="${1:-__PANEL_ORIGIN__}"
if [ -z "$PANEL" ] || [ "$PANEL" = "__PANEL_ORIGIN__" ]; then
  echo "用法: bash install.sh <面板地址，例如 https://gcp.example.com>" >&2
  exit 1
fi
PANEL="${PANEL%/}"

META="http://metadata.google.internal/computeMetadata/v1/instance"
meta() { curl -s -f -H "Metadata-Flavor: Google" "$META/$1" 2>/dev/null || true; }

# 优先读显式 node-id metadata，未配置时回退按 gcp-<id>-proxy 实例名推导
NODE=$(meta attributes/node-id)
if [ -z "$NODE" ]; then
  NAME=$(meta name)
  NODE=$(printf '%s' "$NAME" | sed -E 's/^gcp-//; s/-proxy$//')
fi
TOKEN=$(meta attributes/report-token)

if [ -z "$NODE" ] || [ -z "$TOKEN" ]; then
  echo "缺少节点标识或 report-token metadata（建实例时写进 node-id / report-token metadata）" >&2
  exit 1
fi

command -v jq >/dev/null 2>&1 || { apt-get update -y >/dev/null 2>&1; apt-get install -y jq curl >/dev/null 2>&1 || true; }
command -v jq >/dev/null 2>&1 || { echo "需要 jq" >&2; exit 1; }
command -v sing-box >/dev/null 2>&1 || { echo "需要先装好 sing-box" >&2; exit 1; }

mkdir -p /etc/sing-box /var/lib/proxy-agent /var/log
umask 077
{
  printf 'PANEL=%q\n' "$PANEL"
  printf 'TOKEN=%q\n' "$TOKEN"
  printf 'NODE=%q\n' "$NODE"
} > /etc/proxy-agent.conf
chmod 600 /etc/proxy-agent.conf

cat > /usr/local/bin/proxy-agent.sh <<'EOS'
#!/bin/bash
# 节点代理：每 60 秒跑一次；流量每约 5 分钟上报一次
set -u
[ -r /etc/proxy-agent.conf ] || exit 0
# shellcheck disable=SC1091
. /etc/proxy-agent.conf
CFG=/etc/sing-box/config.json
KEY=/etc/sing-box/reality.key
GENF=/etc/sing-box/cred.gen
ACKF=/etc/sing-box/acked.gen
STATE=/var/lib/proxy-agent/counter
STAMP=/var/lib/proxy-agent/last-report
log() { echo "$(date -u +%FT%TZ) $*" >> /var/log/proxy-agent.log; }

# ---------- 1. 流量上报（约 5 分钟一次，省 KV 写入） ----------
NOW=$(date +%s)
LAST=0
[ -r "$STAMP" ] && read -r LAST < "$STAMP" 2>/dev/null
case "${LAST:-}" in ''|*[!0-9]*) LAST=0;; esac
if [ $((NOW - LAST)) -ge 280 ]; then
  IFACE=$(ip route get 1.1.1.1 2>/dev/null | awk '{print $5; exit}')
  [ -z "${IFACE:-}" ] && IFACE=eth0
  CUR=$(cat "/sys/class/net/$IFACE/statistics/tx_bytes" 2>/dev/null || echo 0)
  MONTH=$(date -u +%Y-%m)
  OLD_MONTH=""; TOTAL=0; PREV=0
  [ -r "$STATE" ] && read -r OLD_MONTH TOTAL PREV < "$STATE" 2>/dev/null
  case "${TOTAL:-}" in ''|*[!0-9]*) TOTAL=0;; esac
  case "${PREV:-}" in ''|*[!0-9]*) PREV=0;; esac
  [ "${OLD_MONTH:-}" != "$MONTH" ] && TOTAL=0 && PREV=0
  if [ "$CUR" -ge "$PREV" ]; then TOTAL=$((TOTAL + CUR - PREV)); else TOTAL=$((TOTAL + CUR)); fi
  printf '%s %s %s\n' "$MONTH" "$TOTAL" "$CUR" > "$STATE"
  REPORT_BODY=$(jq -n --arg node "$NODE" --arg month "$MONTH" --argjson bytes "$TOTAL" \
    '{node:$node,month:$month,bytes:$bytes}')
  if curl -fsS --max-time 15 -X POST "$PANEL/api/report" \
    -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
    -d "$REPORT_BODY" >/dev/null 2>&1; then
    printf '%s\n' "$NOW" > "$STAMP"
  else
    log "report failed"
  fi
fi

# ---------- 2. 凭据同步 ----------
RES=$(curl -fsS --max-time 20 "$PANEL/api/node/config?node=$NODE" \
  -H "authorization: Bearer $TOKEN" 2>/dev/null) || { log "config fetch failed"; exit 0; }

J() { printf '%s' "$RES" | jq -r "$1 // empty" 2>/dev/null; }
GEN=$(J .gen); UUID=$(J .uuid); SID=$(J .sid); SNI=$(J .sni)
[ -z "$GEN" ] && { log "bad payload"; exit 0; }
[ -z "$UUID" ] && { log "bad payload (uuid)"; exit 0; }
[ -z "$SID" ] && { log "bad payload (sid)"; exit 0; }
[ -z "$SNI" ] && SNI=www.apple.com

LOCAL=$(cat "$GENF" 2>/dev/null || echo 0)
CUR_UUID=$(jq -r '.inbounds[0].users[0].uuid // empty' "$CFG" 2>/dev/null || true)
CUR_SID=$(jq -r '.inbounds[0].tls.reality.short_id[0] // empty' "$CFG" 2>/dev/null || true)

# 比对代次 + 实际 UUID/SID：即使换 MASTER_KEY 重建库导致 gen 从 1 重计，也能可靠触发轮换
if [ "$LOCAL" != "$GEN" ] || [ "$CUR_UUID" != "$UUID" ] || [ "$CUR_SID" != "$SID" ] || [ ! -s "$KEY" ]; then
  KP=$(sing-box generate reality-keypair 2>/dev/null) || { log "keypair generation failed"; exit 1; }
  PRIV=$(printf '%s\n' "$KP" | awk -F': *' '/PrivateKey/{print $2}')
  PBK=$(printf '%s\n' "$KP" | awk -F': *' '/PublicKey/{print $2}')
  [ -z "$PRIV" ] || [ -z "$PBK" ] && { log "keypair parse failed"; exit 1; }

  TMP=$(mktemp)
  jq -n --arg u "$UUID" --arg s "$SNI" --arg p "$PRIV" --arg i "$SID" '{
    log: { level: "warn", timestamp: true },
    inbounds: [{
      type: "vless", tag: "vless-in", listen: "0.0.0.0", listen_port: 443,
      users: [{ uuid: $u, flow: "xtls-rprx-vision" }],
      tls: { enabled: true, server_name: $s,
        reality: { enabled: true, handshake: { server: $s, server_port: 443 },
                   private_key: $p, short_id: [$i] } }
    }],
    outbounds: [{ type: "direct", tag: "direct" }, { type: "block", tag: "block" }]
  }' > "$TMP" || { log "jq config build failed"; rm -f "$TMP"; exit 1; }

  if ! sing-box check -c "$TMP" >/dev/null 2>&1; then
    log "sing-box check failed, keeping current config"
    rm -f "$TMP"
    exit 1
  fi

  [ -f "$CFG" ] && cp -a "$CFG" "$CFG.bak"
  umask 077
  jq -n --arg priv "$PRIV" --arg pbk "$PBK" '{priv:$priv,pbk:$pbk}' > "$KEY.new"
  install -m 600 "$TMP" "$CFG"
  mv "$KEY.new" "$KEY"
  rm -f "$TMP" "$ACKF"
  systemctl enable sing-box >/dev/null 2>&1 || true
  systemctl restart sing-box || { log "restart failed"; exit 1; }
  printf '%s\n' "$GEN" > "$GENF"
  log "applied credential gen $GEN"
fi

# ---------- 3. 回报公钥（私钥不出节点） ----------
ACKED=$(cat "$ACKF" 2>/dev/null || echo "")
if [ "$ACKED" != "$GEN" ]; then
  PBK=$(jq -r '.pbk // empty' "$KEY" 2>/dev/null)
  if [ -n "$PBK" ]; then
    ACK_BODY=$(jq -n --arg node "$NODE" --argjson gen "$GEN" --arg pbk "$PBK" \
      '{node:$node,gen:$gen,pbk:$pbk}')
    if curl -fsS --max-time 15 -X POST "$PANEL/api/node/ack" \
      -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
      -d "$ACK_BODY" >/dev/null 2>&1; then
      printf '%s\n' "$GEN" > "$ACKF"
    else
      log "ack failed (gen $GEN)"
    fi
  else
    log "ack skipped: empty pbk (gen $GEN)"
  fi
fi
EOS
chmod +x /usr/local/bin/proxy-agent.sh

cat > /etc/systemd/system/proxy-agent.service <<'EOS'
[Unit]
Description=Proxy node agent (traffic report + credential sync)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/proxy-agent.sh
EOS

cat > /etc/systemd/system/proxy-agent.timer <<'EOS'
[Unit]
Description=Run proxy node agent every minute

[Timer]
OnBootSec=45s
OnUnitActiveSec=60s
AccuracySec=10s
Unit=proxy-agent.service

[Install]
WantedBy=timers.target
EOS

systemctl daemon-reload
systemctl enable --now proxy-agent.timer
systemctl start proxy-agent.service || true

# 清掉旧版的单独上报器（已合并进 proxy-agent）
systemctl disable --now proxy-traffic.timer >/dev/null 2>&1 || true
rm -f /etc/systemd/system/proxy-traffic.service /etc/systemd/system/proxy-traffic.timer /usr/local/bin/traffic-report.sh
systemctl daemon-reload

echo "proxy agent installed for node: $NODE (panel: $PANEL)"
