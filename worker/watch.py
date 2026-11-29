"""切换编排的观察脚本：POST /api/power，然后每 8 秒打印一次三台机器的状态。

用法：
    DASH_KEY=xxxx python3 watch.py jp 20

DASH_KEY 就是面板的访问口令，不要写进代码（仓库里也不放）。
"""

import json
import os
import sys
import time
import urllib.request

B = os.environ.get("PANEL_BASE", "https://gcp.example.com")
K = os.environ.get("DASH_KEY", "")
UA = {"user-agent": "curl/8.7.1"}  # Cloudflare 对 python-urllib 默认 UA 会 403


def state():
    url = f"{B}/api/state?force=1&k={K}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as r:
        return json.load(r)


def show(tag, d):
    st = " ".join(f"{n['id']}={n['status']}" for n in d["nodes"])
    sw = d.get("switching")
    swt = f" switching->{sw['node']}" if sw else ""
    print(f"{time.strftime('%H:%M:%S')} {tag} {st}{swt}", flush=True)


def power(node):
    req = urllib.request.Request(
        f"{B}/api/power?k={K}",
        data=json.dumps({"node": node}).encode(),
        headers={"content-type": "application/json", **UA},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.load(r)


if __name__ == "__main__":
    if not K:
        sys.exit("缺少 DASH_KEY 环境变量（面板访问口令）")

    if len(sys.argv) > 1:
        print("power ->", sys.argv[1], flush=True)
        try:
            show("after-post", power(sys.argv[1]))
        except Exception as e:
            print("power failed:", e, flush=True)

    for _ in range(int(sys.argv[2]) if len(sys.argv) > 2 else 20):
        try:
            show("", state())
        except Exception as e:
            print("poll failed:", e, flush=True)
        time.sleep(8)
