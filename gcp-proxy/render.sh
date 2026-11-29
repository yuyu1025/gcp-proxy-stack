#!/bin/bash
# 从 config.sh（或环境变量）取面板地址，渲染出开机脚本与自检脚本。
#   ./render.sh                        # 读 gcp-proxy/config.sh
#   PANEL_URL=https://x ./render.sh    # 也可以用环境变量覆盖
#
# 注意：脚本里已经不再有 UUID / Reality 私钥这些内容 —— 凭据由节点开机时向面板取，
# 密钥对在节点本地生成。所以这里只需要一个面板地址。
set -euo pipefail
cd "$(dirname "$0")"

if [ -f config.sh ]; then
  # shellcheck disable=SC1091
  . ./config.sh
fi

if [ -z "${PANEL_URL:-}" ]; then
  echo "缺少 PANEL_URL（Worker 面板地址，例如 https://gcp.example.com）" >&2
  echo "写进 config.sh 或 PANEL_URL=... ./render.sh" >&2
  exit 1
fi
PANEL_URL="${PANEL_URL%/}"

render() {
  sed -e "s|__PANEL_URL__|${PANEL_URL}|g" "$1" > "$2"
  chmod +x "$2"
}

render startup-script.template.sh startup-script.sh
render test-node.template.sh test-node.sh

# 生成物里还有占位符就说明漏了替换，直接报错而不是让人带着空地址开机
if grep -q '__[A-Z_]*__' startup-script.sh test-node.sh; then
  echo "渲染后仍有未替换的占位符，请检查模板" >&2
  exit 1
fi

echo "已生成：startup-script.sh ($(wc -l < startup-script.sh | tr -d ' ') 行) / test-node.sh"
echo "上传到实例：gcloud compute instances add-metadata <inst> --zone=<zone> --metadata-from-file=startup-script=startup-script.sh"
