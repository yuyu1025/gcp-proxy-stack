# 复制成 config.sh 后填真实值：cp config.example.sh config.sh
# config.sh 已被 .gitignore 忽略，不要提交。
#
# 生成开机脚本：./render.sh  →  startup-script.sh / test-node.sh
# 这里只需要面板地址 —— UUID、short_id、Reality 密钥对全部由节点和 Worker 自己管。
PANEL_URL="https://gcp.example.com"
GCP_PROJECT="your-project-id"
# 可选：DuckDNS token（也可以部署后在面板里填，会加密存进 KV）
DUCK_TOKEN=""
