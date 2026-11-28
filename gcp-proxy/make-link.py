#!/usr/bin/env python3
"""生成 Shadowrocket / sing-box 节点链接与二维码。

凭据从 gcp-proxy/config.sh（或同名环境变量）读取，不写在代码里。
默认用 DuckDNS 固定域名（IP 变了不用重扫码）；
带参数时用指定主机：python3 make-link.py TW=1.2.3.4
"""
import os
import pathlib
import subprocess
import sys

import qrcode

DOMAINS = {
    "TW": "gcp-tw.duckdns.org",
    "JP": "gcp-jp.duckdns.org",
    "SG": "gcp-sg.duckdns.org",
}
NAMES = {"TW": "GCP-TW-Taipei", "JP": "GCP-JP-Tokyo", "SG": "GCP-SG-Singapore"}
REQUIRED = ("UUID", "PBK", "SHORT_ID")


def load_config() -> dict:
    cfg = {k: os.environ[k] for k in (*REQUIRED, "SNI") if os.environ.get(k)}
    path = pathlib.Path(__file__).with_name("config.sh")
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            cfg.setdefault(key.strip(), value.strip().strip("\"'"))
    missing = [k for k in REQUIRED if not cfg.get(k)]
    if missing:
        sys.exit(f"缺少配置 {missing}：在 gcp-proxy/config.sh 里填，或 export 这几个变量")
    cfg.setdefault("SNI", "www.apple.com")
    return cfg


def build(cfg: dict, host: str, tag: str) -> str:
    return (
        f"vless://{cfg['UUID']}@{host}:443?encryption=none&flow=xtls-rprx-vision"
        f"&security=reality&sni={cfg['SNI']}&fp=chrome&pbk={cfg['PBK']}&sid={cfg['SHORT_ID']}"
        f"&type=tcp&headerType=none#{NAMES.get(tag, tag)}"
    )


def resolve(host: str) -> str:
    try:
        out = subprocess.check_output(["dig", "+short", host, "@1.1.1.1"], text=True)
        return out.strip().splitlines()[0] if out.strip() else ""
    except Exception:
        return ""


def main() -> None:
    cfg = load_config()
    outdir = pathlib.Path(__file__).parent
    if len(sys.argv) > 1:
        targets = [tuple(a.split("=", 1)) for a in sys.argv[1:]]
    else:
        targets = list(DOMAINS.items())

    for tag, host in targets:
        ip = resolve(host)
        link = build(cfg, host, tag)
        png = outdir / f"{NAMES.get(tag, tag)}.png"
        qrcode.make(link).save(png)
        state = f"当前解析 → {ip}" if ip else "当前无解析记录（节点未启动过）"
        print(f"[{tag}] {host}  {state}\n  {link}\n  QR: {png}\n")


if __name__ == "__main__":
    main()
