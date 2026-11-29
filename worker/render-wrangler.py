#!/usr/bin/env python3
"""按环境变量生成 wrangler.toml（生成物不入库）。

setup.sh 和 GitHub Actions 的 deploy-worker 都用它，避免两边各维护一份生成逻辑。

必需：CF_ACCOUNT_ID / KV_ID / GCP_PROJECT
可选：WORKER_NAME（默认 gcp-proxy-panel）、QUOTA_GIB（200）、VLESS_SNI（www.apple.com）、
      PANEL_HOST（绑自定义域时填，如 gcp.example.com）、NODES_JSON（节点清单，JSON 数组）、
      ACCESS_TEAM_DOMAIN（Cloudflare Zero Trust 域名，如 team.cloudflareaccess.com）、
      ACCESS_AUD（Cloudflare Access 应用 AUD 标签）

用法：python3 render-wrangler.py [输出路径，默认 ./wrangler.toml]
"""

import json
import os
import pathlib
import sys


def env(key, default=""):
    return (os.environ.get(key) or default).strip()


def need(key):
    value = env(key)
    if not value:
        sys.exit(f"缺少环境变量 {key}")
    return value


def main():
    account = need("CF_ACCOUNT_ID")
    kv_id = need("KV_ID")
    project = need("GCP_PROJECT")
    name = env("WORKER_NAME", "gcp-proxy-panel") or "gcp-proxy-panel"
    quota = env("QUOTA_GIB", "200") or "200"
    sni = env("VLESS_SNI") or env("SNI") or "www.apple.com"
    panel_host = env("PANEL_HOST")
    access_team_domain = env("ACCESS_TEAM_DOMAIN").removeprefix("https://").removeprefix("http://").rstrip("/")
    access_aud = env("ACCESS_AUD")

    nodes_raw = env("NODES_JSON")
    nodes = None
    if nodes_raw:
        try:
            nodes = json.loads(nodes_raw)
        except json.JSONDecodeError as err:
            sys.exit(f"NODES_JSON 不是合法 JSON：{err}")
        if not isinstance(nodes, list) or not nodes:
            sys.exit("NODES_JSON 需要是非空数组")
        for node in nodes:
            missing = {"id", "host", "instance", "zone"} - set(node)
            if missing:
                sys.exit(f"NODES_JSON 里的节点缺少字段 {sorted(missing)}：{node}")

    lines = [
        f'name = "{name}"',
        'main = "src/index.js"',
        'compatibility_date = "2026-11-01"',
        f'account_id = "{account}"',
        "workers_dev = true",
        "",
        "[[rules]]",
        'type = "Text"',
        'globs = ["**/*.sh"]',
        "fallthrough = true",
        "",
        "[observability]",
        "enabled = true",
        "",
        "[triggers]",
        'crons = ["* * * * *"]',
        "",
        "[[kv_namespaces]]",
        'binding = "STATE"',
        f'id = "{kv_id}"',
        "",
        "[vars]",
        f'GCP_PROJECT = "{project}"',
        f'QUOTA_GIB = "{quota}"',
        f'VLESS_SNI = "{sni}"',
    ]
    if access_team_domain:
        lines.append(f'ACCESS_TEAM_DOMAIN = "{access_team_domain}"')
    if access_aud:
        lines.append(f'ACCESS_AUD = "{access_aud}"')
    if nodes:
        lines += ["NODES_JSON = '''", json.dumps(nodes, ensure_ascii=False), "'''"]
    # *.workers.dev 不能作为 custom_domain 路由，仅真正自定义域名才生成 [[routes]]
    panel_host_clean = panel_host.rstrip("/")
    if panel_host_clean and not panel_host_clean.lower().endswith(".workers.dev"):
        lines += ["", "[[routes]]", f'pattern = "{panel_host_clean}"', "custom_domain = true"]

    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "wrangler.toml")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
