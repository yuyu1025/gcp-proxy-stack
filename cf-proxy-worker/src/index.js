import { describe, instanceAction, hasCredentials } from "./gcp.js";
import { renderPage, renderLogin } from "./ui.js";
import { AGENT_SH } from "./agent.js";

const GIB = 1024 ** 3;
const BUSY = ["RUNNING", "STAGING", "PROVISIONING"];

export const NODES = [
  {
    id: "tw",
    name: "台湾 · 台北",
    cn: "台湾",
    fixed: "台湾-台北",
    flag: "TW",
    region: "asia-east1",
    host: "gcp-tw.duckdns.org",
    instance: "gcp-tw-proxy",
    zone: "asia-east1-b",
  },
  {
    id: "jp",
    name: "日本 · 东京",
    cn: "日本",
    fixed: "日本-东京",
    flag: "JP",
    region: "asia-northeast1",
    host: "gcp-jp.duckdns.org",
    instance: "gcp-jp-proxy",
    zone: "asia-northeast1-b",
  },
  {
    id: "sg",
    name: "新加坡",
    cn: "新加坡",
    fixed: "新加坡",
    flag: "SG",
    region: "asia-southeast1",
    host: "gcp-sg.duckdns.org",
    instance: "gcp-sg-proxy",
    zone: "asia-southeast1-b",
  },
];

// 节点凭据从 Worker secret 读，不写进仓库：VLESS_UUID / VLESS_PBK / VLESS_SID（SNI 走 vars，默认 www.apple.com）
const creds = (env) => ({
  uuid: env.VLESS_UUID,
  sni: env.VLESS_SNI || "www.apple.com",
  pbk: env.VLESS_PBK,
  sid: env.VLESS_SID,
});

// ---------- helpers ----------

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });

const monthKey = (d = new Date()) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function getCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

function authorized(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get("k") || getCookie(request, "pk");
  return safeEqual(key, env.DASH_KEY);
}

// 每个地区各有一份免费额度（三个地区合计 3 × 200 GB）
const quotaBytes = (env) => Number(env.QUOTA_GIB || 200) * GIB;
const quotaTotal = (env) => quotaBytes(env) * NODES.length;

// ---------- traffic state ----------

async function readTraffic(env, month) {
  const raw = await env.STATE.get(`traffic:${month}`, "json");
  return raw || {};
}

async function writeTraffic(env, month, data) {
  await env.STATE.put(`traffic:${month}`, JSON.stringify(data));
}

// ---------- 切换意图 ----------

const readWant = (env) => env.STATE.get("want", "json");
const setWant = (env, want) => env.STATE.put("want", JSON.stringify(want));

// ---------- 订阅 ----------

function vlessLink(env, host, name) {
  const c = creds(env);
  const q = new URLSearchParams({
    encryption: "none",
    flow: "xtls-rprx-vision",
    security: "reality",
    sni: c.sni,
    fp: "chrome",
    pbk: c.pbk,
    sid: c.sid,
    type: "tcp",
    headerType: "none",
  });
  return `vless://${c.uuid}@${host}:443?${q.toString()}#${encodeURIComponent(name)}`;
}

// 每个地区两个入口：固定名（供代理链引用）+ 带该地区剩余流量的名字（在客户端里直接看用量）
function subEntries(quota, traffic) {
  const out = [];
  for (const n of NODES) {
    const used = Number((traffic[n.id] && traffic[n.id].b) || 0);
    const left = Math.max(0, quota - used) / GIB;
    // 向下取一位小数，避免刚用掉几 MB 还显示 200.0；整数值不补 .0
    const v = Math.floor(left * 10) / 10;
    const leftText = `${Number.isInteger(v) ? v : v.toFixed(1)}GB`;
    out.push({ host: n.host, name: n.fixed, node: n.id });
    out.push({ host: n.host, name: `${n.cn}-剩余 ${leftText}`, node: n.id, traffic: true });
  }
  return out;
}

function clashConfig(entries, c) {
  const lines = ["port: 7890", "socks-port: 7891", "allow-lan: false", "mode: rule", "log-level: info", "proxies:"];
  for (const e of entries) {
    lines.push(
      `  - name: "${e.name}"`,
      `    type: vless`,
      `    server: ${e.host}`,
      `    port: 443`,
      `    uuid: ${c.uuid}`,
      `    network: tcp`,
      `    udp: true`,
      `    tls: true`,
      `    flow: xtls-rprx-vision`,
      `    servername: ${c.sni}`,
      `    client-fingerprint: chrome`,
      `    reality-opts:`,
      `      public-key: ${c.pbk}`,
      `      short-id: ${c.sid}`
    );
  }
  lines.push("proxy-groups:");
  lines.push(`  - name: "PROXY"`);
  lines.push(`    type: select`);
  lines.push(`    proxies:`);
  for (const e of entries) lines.push(`      - "${e.name}"`);
  lines.push("rules:", "  - MATCH,PROXY");
  return lines.join("\n") + "\n";
}

function subUserInfo(total, quota) {
  const now = new Date();
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000;
  return `upload=0; download=${total}; total=${quota}; expire=${end}`;
}

// ---------- 状态 ----------

const statusCache = new Map();

async function nodeStatus(env, node, force = false) {
  const hit = statusCache.get(node.id);
  if (!force && hit && Date.now() - hit.ts < 12000) return hit.value;
  if (!hasCredentials(env)) return { status: "UNKNOWN", ip: null };
  try {
    const value = await describe(env, node);
    statusCache.set(node.id, { ts: Date.now(), value });
    return value;
  } catch (err) {
    return { status: "ERROR", ip: null, error: String(err.message || err) };
  }
}

async function buildState(env, { force = false } = {}) {
  const month = monthKey();
  const traffic = await readTraffic(env, month);
  const quota = quotaBytes(env);
  const totalQuota = quotaTotal(env);

  const nodes = await Promise.all(
    NODES.map(async (node) => {
      const st = await nodeStatus(env, node, force);
      const rec = traffic[node.id] || {};
      const bytes = Number(rec.b || 0);
      return {
        id: node.id,
        name: node.name,
        cn: node.cn,
        fixed: node.fixed,
        tag: node.fixed,
        flag: node.flag,
        region: node.region,
        host: node.host,
        status: st.status,
        ip: st.ip || null,
        bytes,
        quota,
        remaining: Math.max(0, quota - bytes),
        reportedAt: Number(rec.ts || 0),
        link: vlessLink(env, node.host, node.fixed),
      };
    })
  );

  const total = nodes.reduce((sum, n) => sum + n.bytes, 0);
  const want = await readWant(env);
  const switching =
    want && !want.done && want.node !== "off"
      ? { node: want.node, since: want.since, ready: Boolean(want.ready) }
      : null;

  return {
    ok: true,
    month,
    quota,
    quotaTotal: totalQuota,
    total,
    remaining: Math.max(0, totalQuota - total),
    nodes,
    switching,
    cron: {
      last: Number((await env.STATE.get("cron:last")) || 0),
      err: (await env.STATE.get("cron:err")) || "",
    },
    controlEnabled: hasCredentials(env),
    now: Date.now(),
  };
}

// ---------- 滚动切换 ----------

// 目标机 RUNNING + 收到就绪回报（或超时兜底）之后，才去关旧机；切换期间两台同时在跑
async function reconcile(env, { force = false } = {}) {
  const want = await readWant(env);
  if (!want || want.done) return null;

  if (!force) {
    const last = Number(await env.STATE.get("reconcileAt")) || 0;
    if (Date.now() - last < 8000) return null;
    await env.STATE.put("reconcileAt", String(Date.now()));
  }

  const target = NODES.find((n) => n.id === want.node);
  if (!target) return null;

  const states = await Promise.all(NODES.map((n) => nodeStatus(env, n, true)));
  const idx = NODES.findIndex((n) => n.id === want.node);
  const elapsed = Date.now() - want.since;

  if (states[idx].status !== "RUNNING") {
    if (elapsed > 180000 && !want.retried) {
      want.retried = true;
      await setWant(env, want);
      await instanceAction(env, target, "start").catch(() => null);
    }
    return null;
  }

  const readyAt = Number(await env.STATE.get(`ready:${target.id}`)) || 0;
  const readyOk = want.ready === true || readyAt >= want.since;
  if (!readyOk && elapsed < 150000) return null; // 新节点还在开机，旧节点继续服务

  const stops = [];
  NODES.forEach((n, i) => {
    if (n.id === target.id) return;
    if (BUSY.includes(states[i].status)) stops.push(instanceAction(env, n, "stop").catch(() => null));
  });
  await Promise.all(stops);

  want.done = Date.now();
  await setWant(env, want);
  return want;
}

async function powerTo(env, target) {
  if (target === "off") {
    const states = await Promise.all(NODES.map((n) => nodeStatus(env, n, true)));
    await Promise.all(
      NODES.map((n, i) => (BUSY.includes(states[i].status) ? instanceAction(env, n, "stop").catch(() => null) : null))
    );
    await setWant(env, { node: "off", since: Date.now(), done: Date.now() });
    return;
  }

  const node = NODES.find((n) => n.id === target);
  const st = await nodeStatus(env, node, true);
  const alreadyUp = BUSY.includes(st.status);

  await setWant(env, { node: target, since: Date.now(), done: 0, ready: alreadyUp });
  if (!alreadyUp) await instanceAction(env, node, "start");
  // 已经在跑的情况可以直接收尾，不必等就绪回报
  if (alreadyUp) await reconcile(env, { force: true });
}

// ---------- 路由 ----------

async function handleSub(request, env, token) {
  if (!safeEqual(token, env.SUB_TOKEN)) return new Response("not found", { status: 404 });

  const month = monthKey();
  const quota = quotaBytes(env);
  const traffic = await readTraffic(env, month);
  const total = Object.values(traffic).reduce((s, v) => s + Number((v && v.b) || 0), 0);

  const entries = subEntries(quota, traffic);
  const c = creds(env);
  if (!c.uuid || !c.pbk || !c.sid) {
    return new Response("missing VLESS credentials (VLESS_UUID / VLESS_PBK / VLESS_SID)", { status: 503 });
  }
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  const url = new URL(request.url);
  const clash = url.searchParams.get("target") === "clash" || url.searchParams.get("flag") === "clash" || ua.includes("clash");

  const headers = {
    "cache-control": "no-store",
    "profile-update-interval": "6",
    "subscription-userinfo": subUserInfo(total, quotaTotal(env)),
  };

  if (clash) {
    return new Response(clashConfig(entries, c), {
      headers: { ...headers, "content-type": "text/yaml; charset=utf-8" },
    });
  }

  const body = entries.map((e) => vlessLink(env, e.host, e.name)).join("\n") + "\n";
  return new Response(btoa(unescape(encodeURIComponent(body))), {
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
}

async function handleReport(request, env) {
  const auth = request.headers.get("authorization") || "";
  if (!safeEqual(auth.replace(/^Bearer\s+/i, ""), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const node = NODES.find((n) => n.id === body.node);
  if (!node) return json({ ok: false, error: "unknown node" }, 400);
  const month = String(body.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return json({ ok: false, error: "bad month" }, 400);
  const bytes = Number(body.bytes);
  if (!Number.isFinite(bytes) || bytes < 0) return json({ ok: false, error: "bad bytes" }, 400);

  const data = await readTraffic(env, month);
  const prev = Number((data[node.id] && data[node.id].b) || 0);
  data[node.id] = { b: Math.max(prev, Math.round(bytes)), ts: Date.now() };
  await writeTraffic(env, month, data);
  return json({ ok: true, node: node.id, month, bytes: data[node.id].b });
}

async function handleReady(request, env) {
  const auth = request.headers.get("authorization") || "";
  if (!safeEqual(auth.replace(/^Bearer\s+/i, ""), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const node = NODES.find((n) => n.id === body.node);
  if (!node) return json({ ok: false, error: "unknown node" }, 400);
  await env.STATE.put(`ready:${node.id}`, String(Date.now()));
  return json({ ok: true, node: node.id });
}

async function handlePower(request, env) {
  if (!hasCredentials(env)) return json({ ok: false, error: "未配置 GCP 服务账号" }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const target = String(body.node || "");
  if (target !== "off" && !NODES.some((n) => n.id === target)) {
    return json({ ok: false, error: "unknown node" }, 400);
  }

  await powerTo(env, target);
  return json(await buildState(env, { force: true }));
}

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/healthz") return new Response("ok");

  if (path === "/agent.sh") {
    return new Response(AGENT_SH, {
      headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (path.startsWith("/sub/")) {
    return handleSub(request, env, decodeURIComponent(path.slice(5)));
  }

  if (path === "/api/report" && request.method === "POST") return handleReport(request, env);
  if (path === "/api/ready" && request.method === "POST") return handleReady(request, env);

  if (!authorized(request, env)) {
    const supplied = url.searchParams.get("k");
    return new Response(renderLogin(supplied !== null), {
      status: supplied !== null ? 403 : 401,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  const headers = new Headers({ "cache-control": "no-store" });
  if (url.searchParams.get("k")) {
    headers.append("set-cookie", `pk=${env.DASH_KEY}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
  }

  if (path === "/api/state") {
    const state = await buildState(env, { force: url.searchParams.get("force") === "1" });
    if (state.switching && ctx) ctx.waitUntil(reconcile(env).catch(() => null));
    return json(state, 200, { "set-cookie": headers.get("set-cookie") || "" });
  }

  if (path === "/api/power" && request.method === "POST") return handlePower(request, env);

  if (path === "/api/reconcile" && request.method === "POST") {
    const done = await reconcile(env, { force: true });
    return json({ ok: true, done: Boolean(done), state: await buildState(env, { force: true }) });
  }

  if (path === "/") {
    const state = await buildState(env);
    const subUrl = `${url.origin}/sub/${env.SUB_TOKEN}`;
    headers.set("content-type", "text/html; charset=utf-8");
    return new Response(renderPage(state, subUrl), { headers });
  }

  return new Response("not found", { status: 404 });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (err) {
      return json({ ok: false, error: String((err && err.message) || err) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    try {
      await env.STATE.put("cron:last", String(Date.now()));
      await reconcile(env);
      await env.STATE.put("cron:err", "");
    } catch (err) {
      await env.STATE.put("cron:err", String((err && err.message) || err));
    }
  },
};
