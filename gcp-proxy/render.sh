#!/bin/bash
# 从 config.sh（或环境变量）把凭据填进模板，生成真正可用的脚本。
#   ./render.sh            # 读 gcp-proxy/config.sh
#   UUID=... PBK=... ... ./render.sh   # 也可以用环境变量覆盖
set -euo pipefail
cd "$(dirname "$0")"

if [ -f config.sh ]; then
  # shellcheck disable=SC1091
  . ./config.sh
fi

missing=""
for v in UUID PRIV_KEY PBK SHORT_ID; do
  val="${!v:-}"
  [ -n "$val" ] || missing="$missing $v"
done
if [ -n "$missing" ]; then
  echo "缺少配置:$missing" >&2
  echo "先 cp config.example.sh config.sh 并填值（或 export 这几个变量）" >&2
  exit 1
fi
SNI="${SNI:-www.apple.com}"

render() {
  sed -e "s|__UUID__|${UUID}|g" \
      -e "s|__PRIV_KEY__|${PRIV_KEY}|g" \
      -e "s|__PBK__|${PBK}|g" \
      -e "s|__SHORT_ID__|${SHORT_ID}|g" \
      -e "s|__SNI__|${SNI}|g" \
      "$1" > "$2"
  chmod +x "$2"
}

render startup-script.template.sh startup-script.sh
render test-node.template.sh test-node.sh

# 生成物里还有占位符就说明漏了替换，直接报错而不是让人带着空凭据开机
if grep -q '__[A-Z_]*__' startup-script.sh test-node.sh; then
  echo "渲染后仍有未替换的占位符，请检查模板" >&2
  exit 1
fi

echo "已生成：startup-script.sh ($(wc -l < startup-script.sh | tr -d ' ') 行) / test-node.sh"
echo "上传到实例：gcloud compute instances add-metadata <inst> --zone=<zone> --metadata-from-file=startup-script=startup-script.sh"
