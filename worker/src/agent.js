// 节点侧代理脚本（流量上报 + 凭据同步）随 Worker 一起部署，节点从 /agent.sh 拉取
import shell from "./agent.sh";

export function agentSh(base) {
  // 面板地址由调用方通过参数传入（installer 的 $1），这里只做兜底替换
  const origin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return "";
    }
  })();
  return origin ? shell.replace(/__PANEL_ORIGIN__/g, origin) : shell;
}
