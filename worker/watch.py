"""切换编排的观察脚本：POST /admin/api/power，然后每 8 秒打印一次三台机器的状态。

用法（推荐 Cloudflare Zero Trust Service Token）：
    PANEL_BASE=https://gcp.example.com \
    CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... \
    python3 watch.py jp 20

未启用 Zero Trust 时，兼容旧 DASH_KEY 口令模式：
    PANEL_BASE=https://gcp.example.com DASH_KEY=xxxx python3 watch.py jp 20
"""

import json
import os
import sys
import time
import urllib.request

B = os.environ.get("PANEL_BASE", "https://gcp.example.com").rstrip("/")
CID = os.environ.get("CF_ACCESS_CLIENT_ID", "").strip()
CSEC = os.environ.get("CF_ACCESS_CLIENT_SECRET", "").strip()
K = os.environ.get("DASH_KEY", "").strip()
HEADERS = {"user-agent": "curl/8.7.1"}  # Cloudflare 对 python-urllib 默认 UA 会 403
if CID and CSEC:
    HEADERS["CF-Access-Client-Id"] = CID
    HEADERS["CF-Access-Client-Secret"] = CSEC


def qs(extra=""):
    parts = [p for p in (extra, f"k={K}" if (K and not (CID and CSEC)) else "") if p]
    return ("?" + "&".join(parts)) if parts else ""


def state():
    url = f"{B}/admin/api/state{qs('force=1')}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=40) as r:
        return json.load(r)


def show(tag, d):
    st = " ".join(f"{n['id']}={n['status']}" for n in d["nodes"])
    sw = d.get("switching")
    swt = f" switching->{sw['node']}" if sw else ""
    print(f"{time.strftime('%H:%M:%S')} {tag} {st}{swt}", flush=True)


def power(node):
    req = urllib.request.Request(
        f"{B}/admin/api/power{qs()}",
        data=json.dumps({"node": node}).encode(),
        headers={"content-type": "application/json", **HEADERS},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.load(r)


if __name__ == "__main__":
    if not (CID and CSEC) and not K:
        sys.exit("缺少认证凭据：请提供 CF_ACCESS_CLIENT_ID + CF_ACCESS_CLIENT_SECRET（或旧版 DASH_KEY）")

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
