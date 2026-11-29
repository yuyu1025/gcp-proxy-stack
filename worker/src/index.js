import { describe, instanceAction, hasCredentials } from "./gcp.js";
import { renderPage, renderLogin } from "./ui.js";
import { agentSh } from "./agent.js";
import { loadStore, saveStore, credsOf, desiredOf, newUuid, newSid, hasMasterKey } from "./secretstore.js";

const GIB = 1024 ** 3;
const BUSY = ["RUNNING", "STAGING", "PROVISIONING"];

// 内置示例节点（三地区结构示例）。host 是占位符，直接部署是连不上的 ——
// 自己部署务必在 wrangler.toml 的 [vars] 里放 NODES_JSON（数组，格式与下面一致），
// 会整体覆盖这份默认值；setup.sh 会按你的输入生成。
const DEFAULT_NODES = [
  {
    id: "tw",
    name: "台湾 · 台北",
    cn: "台湾",
    fixed: "台湾-台北",
    flag: "TW",
    region: "asia-east1",
    host: "gcp-{tw,jp,sg}.duckdns.org",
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
    host: "gcp-{tw,jp,sg}.duckdns.org",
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
    host: "gcp-{tw,jp,sg}.duckdns.org",
    instance: "gcp-sg-proxy",
    zone: "asia-southeast1-b",
  },
];

// 节点清单：优先读 [vars] NODES_JSON，缺省用内置三地
let warnedFallback = false;

function nodesOf(env) {
  const raw = env.NODES_JSON;
  if (raw) {
    try {
      const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(arr) && arr.length) return arr;
    } catch (err) {
      console.error("NODES_JSON 解析失败，回退内置节点：", err.message);
    }
  }
  if (!warnedFallback) {
    warnedFallback = true;
    console.warn("未配置 NODES_JSON，回退到内置示例节点：域名是占位符，订阅里的链接连不上");
  }
  return DEFAULT_NODES;
}

const sniOf = (env) => env.VLESS_SNI || "www.apple.com";

// 服务账号：优先密钥库（加密存 KV），其次环境变量
function saOf(env, st) {
  if (st && st.gcp && st.gcp.email && st.gcp.key) return st.gcp;
  if (env.GCP_SA_EMAIL && env.GCP_SA_KEY) return { email: env.GCP_SA_EMAIL, key: env.GCP_SA_KEY };
  return null;
}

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

function bearer(request) {
  return (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
}

// 每个地区各有一份免费额度（三个地区合计 3 × 200 GB）
const quotaBytes = (env) => Number(env.QUOTA_GIB || 200) * GIB;
const quotaTotal = (env) => quotaBytes(env) * nodesOf(env).length;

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

function vlessLink(c, sni, host, name) {
  const q = new URLSearchParams({
    encryption: "none",
    flow: "xtls-rprx-vision",
    security: "reality",
    sni,
    fp: "chrome",
    pbk: c.pbk,
    sid: c.sid,
    type: "tcp",
    headerType: "none",
  });
  return `vless://${c.uuid}@${host}:443?${q.toString()}#${encodeURIComponent(name)}`;
}

// 每个地区两个入口：固定名（供代理链引用）+ 带该地区剩余流量的名字（在客户端里直接看用量）
function subEntries(quota, traffic, nodes, store) {
  const out = [];
  for (const n of nodes) {
    if (!credsOf(store, n.id)) continue; // 还没回报过公钥的节点先不上订阅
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

function clashConfig(entries, store, sni) {
  const lines = ["port: 7890", "socks-port: 7891", "allow-lan: false", "mode: rule", "log-level: info", "proxies:"];
  for (const e of entries) {
    const c = credsOf(store, e.node);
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
      `    servername: ${sni}`,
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

async function nodeStatus(env, st, node, force = false) {
  const hit = statusCache.get(node.id);
  if (!force && hit && Date.now() - hit.ts < 12000) return hit.value;
  const sa = saOf(env, st);
  if (!hasCredentials(sa)) return { status: "UNKNOWN", ip: null };
  try {
    const value = await describe(env.GCP_PROJECT, sa, node);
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

  const listed = nodesOf(env);
  const store = await loadStore(env, listed);
  const nst = await Promise.all(listed.map((node) => nodeStatus(env, store, node, force)));

  const nodes = listed.map((node, i) => {
    const st = nst[i];
    const rec = traffic[node.id] || {};
    const bytes = Number(rec.b || 0);
    const c = credsOf(store, node.id);
    const meta = store.nodes[node.id] || {};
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
      link: c ? vlessLink(c, sniOf(env), node.host, node.fixed) : "",
      gen: Number(meta.gen || 0),
      pendingGen: meta.next ? Number(meta.next.gen) : 0,
      keyAckedAt: Number(meta.updatedAt || 0),
    };
  });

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
    secrets: {
      encrypted: Boolean(store.persistent),
      masterKey: hasMasterKey(env),
      broken: store.broken || "",
      gcpFromStore: Boolean(store.gcp && store.gcp.key),
      duck: Boolean(store.duck && store.duck.token),
      nodes: nodes.reduce((acc, n) => {
        acc[n.id] = { gen: n.gen, pendingGen: n.pendingGen, keyAckedAt: n.keyAckedAt, hasKey: Boolean(n.link) };
        return acc;
      }, {}),
    },
    controlEnabled: hasCredentials(saOf(env, store)),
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

  const nodes = nodesOf(env);
  const target = nodes.find((n) => n.id === want.node);
  if (!target) return null;

  const st = await loadStore(env, nodes);
  const states = await Promise.all(nodes.map((n) => nodeStatus(env, st, n, true)));
  const idx = nodes.findIndex((n) => n.id === want.node);
  const elapsed = Date.now() - want.since;

  if (states[idx].status !== "RUNNING") {
    if (elapsed > 180000 && !want.retried) {
      want.retried = true;
      await setWant(env, want);
      await instanceAction(env.GCP_PROJECT, saOf(env, st), target, "start").catch(() => null);
    }
    return null;
  }

  const readyAt = Number(await env.STATE.get(`ready:${target.id}`)) || 0;
  const readyOk = want.ready === true || readyAt >= want.since;
  if (!readyOk && elapsed < 150000) return null; // 新节点还在开机，旧节点继续服务

  const stops = [];
  nodes.forEach((n, i) => {
    if (n.id === target.id) return;
    if (BUSY.includes(states[i].status)) {
      stops.push(instanceAction(env.GCP_PROJECT, saOf(env, st), n, "stop").catch(() => null));
    }
  });
  await Promise.all(stops);

  want.done = Date.now();
  await setWant(env, want);
  return want;
}

async function powerTo(env, target) {
  const nodes = nodesOf(env);
  const st = await loadStore(env, nodes);
  const sa = saOf(env, st);
  if (target === "off") {
    const states = await Promise.all(nodes.map((n) => nodeStatus(env, st, n, true)));
    await Promise.all(
      nodes.map((n, i) => (BUSY.includes(states[i].status) ? instanceAction(env.GCP_PROJECT, sa, n, "stop").catch(() => null) : null))
    );
    await setWant(env, { node: "off", since: Date.now(), done: Date.now() });
    return;
  }

  const node = nodes.find((n) => n.id === target);
  const st2 = await nodeStatus(env, st, node, true);
  const alreadyUp = BUSY.includes(st2.status);

  await setWant(env, { node: target, since: Date.now(), done: 0, ready: alreadyUp });
  if (!alreadyUp) await instanceAction(env.GCP_PROJECT, sa, node, "start");
  // 已经在跑的情况可以直接收尾，不必等就绪回报
  if (alreadyUp) await reconcile(env, { force: true });
}

// ---------- DuckDNS：由 Worker 按 GCP 上的实际公网 IP 维护 ----------

async function dnsSync(env, store, { force = false } = {}) {
  const duck = store && store.duck && store.duck.token;
  if (!duck) return [];
  const nodes = nodesOf(env);
  const states = await Promise.all(nodes.map((n) => nodeStatus(env, store, n, true)));
  const done = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const ip = states[i].ip;
    if (states[i].status !== "RUNNING" || !ip) continue;
    // 没变也要每小时强刷一次：DuckDNS 那边被改坏时能自己长回来
    const lastIp = await env.STATE.get(`dns:${n.id}`);
    const lastAt = Number(await env.STATE.get(`dnsAt:${n.id}`)) || 0;
    if (!force && lastIp === ip && Date.now() - lastAt < 3600000) continue;
    const domain = String(n.host || "").replace(/\.duckdns\.org$/i, "");
    if (!domain || domain === n.host) continue;
    try {
      const res = await fetch(
        `https://www.duckdns.org/update?domains=${encodeURIComponent(domain)}&token=${encodeURIComponent(duck)}&ip=${encodeURIComponent(ip)}`
      );
      const txt = (await res.text()).trim();
      if (txt === "OK") {
        await env.STATE.put(`dns:${n.id}`, ip);
        await env.STATE.put(`dnsAt:${n.id}`, String(Date.now()));
        done.push({ node: n.id, host: n.host, ip });
      } else {
        console.error("duckdns update failed", n.id, txt.slice(0, 40));
      }
    } catch (err) {
      console.error("duckdns error", n.id, err.message);
    }
  }
  return done;
}

// ---------- 路由 ----------

async function handleSub(request, env, token) {
  if (!safeEqual(token, env.SUB_TOKEN)) return new Response("not found", { status: 404 });

  const month = monthKey();
  const quota = quotaBytes(env);
  const traffic = await readTraffic(env, month);
  const total = Object.values(traffic).reduce((s, v) => s + Number((v && v.b) || 0), 0);
  const store = await loadStore(env, nodesOf(env));

  const entries = subEntries(quota, traffic, nodesOf(env), store);
  if (!entries.length) {
    return new Response("no node credentials yet (节点还没回报公钥)", { status: 503 });
  }
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  const url = new URL(request.url);
  const clash = url.searchParams.get("target") === "clash" || url.searchParams.get("flag") === "clash" || ua.includes("clash");
  const sni = sniOf(env);

  const headers = {
    "cache-control": "no-store",
    "profile-update-interval": "6",
    "subscription-userinfo": subUserInfo(total, quotaTotal(env)),
  };

  if (clash) {
    return new Response(clashConfig(entries, store, sni), {
      headers: { ...headers, "content-type": "text/yaml; charset=utf-8" },
    });
  }

  const body =
    entries
      .map((e) => vlessLink(credsOf(store, e.node), sni, e.host, e.name))
      .join("\n") + "\n";
  return new Response(btoa(unescape(encodeURIComponent(body))), {
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
}

async function handleReport(request, env) {
  if (!safeEqual(bearer(request), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const node = nodesOf(env).find((n) => n.id === body.node);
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
  if (!safeEqual(bearer(request), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const node = nodesOf(env).find((n) => n.id === body.node);
  if (!node) return json({ ok: false, error: "unknown node" }, 400);
  await env.STATE.put(`ready:${node.id}`, String(Date.now()));
  return json({ ok: true, node: node.id });
}

// 节点开机/定时来取自己该用的凭据
async function handleNodeConfig(request, env) {
  if (!safeEqual(bearer(request), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  const url = new URL(request.url);
  const id = url.searchParams.get("node") || "";
  const node = nodesOf(env).find((n) => n.id === id);
  if (!node) return json({ ok: false, error: "unknown node" }, 400);

  const store = await loadStore(env, nodesOf(env));
  const want = desiredOf(store, id);
  if (!want) return json({ ok: false, error: "no such node in store" }, 404);

  return json({
    ok: true,
    node: id,
    gen: want.gen,
    uuid: want.uuid,
    sid: want.sid,
    pbk: want.pbk,
    pending: want.pending,
    sni: sniOf(env),
    panel: url.origin,
  });
}

// 节点应用完成后回报公钥（私钥永远不出节点）
async function handleNodeAck(request, env) {
  if (!safeEqual(bearer(request), env.REPORT_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const id = String(body.node || "");
  const nodes = nodesOf(env);
  if (!nodes.some((n) => n.id === id)) return json({ ok: false, error: "unknown node" }, 400);

  const store = await loadStore(env, nodes);
  const rec = store.nodes[id];
  if (!rec) return json({ ok: false, error: "no such node in store" }, 404);
  if (!store.persistent) return json({ ok: false, error: "密钥库不可写" }, 503);

  const gen = Number(body.gen);
  const pbk = String(body.pbk || "").trim();
  let applied = false;

  if (rec.next && gen === Number(rec.next.gen)) {
    rec.prev = { uuid: rec.uuid, sid: rec.sid, pbk: rec.pbk };
    rec.uuid = rec.next.uuid;
    rec.sid = rec.next.sid;
    rec.gen = rec.next.gen;
    if (pbk) rec.pbk = pbk;
    rec.keyGen = Number(rec.keyGen || 0) + 1;
    delete rec.next;
    applied = true;
  } else if (gen === Number(rec.gen)) {
    const changed = Boolean(pbk) && pbk !== rec.pbk;
    if (pbk) rec.pbk = pbk;
    if (changed) rec.keyGen = Number(rec.keyGen || 0) + 1;
    applied = true;
  } else {
    return json(
      { ok: false, error: "gen mismatch", gen: rec.gen, pending: rec.next ? rec.next.gen : 0 },
      409
    );
  }

  rec.updatedAt = Date.now();
  if (applied) store.events = [...(store.events || []), { at: Date.now(), action: "ack", node: id, gen: rec.gen }];
  await saveStore(env, store, ["nodes"]);
  return json({ ok: true, node: id, gen: rec.gen });
}

// 轮换：给节点排一套新凭据（UUID + short_id），节点拿到后自己重生 Reality 密钥对
async function handleRotate(request, env, url) {
  let body = {};
  if (request.method === "POST") {
    try {
      body = await request.json();
    } catch {}
  }
  const store = await loadStore(env, nodesOf(env));
  if (!store.persistent) {
    return json({ ok: false, error: store.broken || "密钥库未初始化（先给 Worker 设置 MASTER_KEY）" }, 503);
  }

  const nodes = nodesOf(env);
  const raw = body.nodes || url.searchParams.get("node") || "all";
  const wanted = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const all = wanted.includes("all") || !wanted.length;
  const targets = (all ? nodes.map((n) => n.id) : wanted).filter((id) => store.nodes[id]);
  if (!targets.length) return json({ ok: false, error: "没有匹配的节点" }, 400);

  const now = Date.now();
  const rotated = [];
  for (const id of targets) {
    const rec = store.nodes[id];
    const base = rec.next || rec;
    rec.next = { uuid: newUuid(), sid: newSid(), pbk: "", gen: Number(base.gen) + 1, at: now };
    rotated.push({ id, gen: rec.next.gen });
  }
  store.events = [...(store.events || []), { at: now, action: "rotate", nodes: targets }];
  await saveStore(env, store, ["nodes"]);

  return json({
    ok: true,
    rotated,
    note: "节点会在 60 秒内取到新凭据并回报公钥；回报后订阅自动切换，订阅地址不变",
    panel: url.origin,
  });
}

async function handleSecret(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const store = await loadStore(env, nodesOf(env));
  if (!store.persistent) return json({ ok: false, error: "密钥库未初始化" }, 503);

  const kind = String(body.kind || "");
  if (kind === "duck") {
    const token = String(body.token || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(token)) return json({ ok: false, error: "token 格式不像 DuckDNS 的 UUID" }, 400);
    store.duck = { token };
    await saveStore(env, store, ["duck"]);
    return json({ ok: true, duck: true });
  }
  if (kind === "gcp") {
    let email = String(body.email || "").trim();
    let key = String(body.key || "").replace(/\\n/g, "\n").trim();
    if (!email && key.trim().startsWith("{")) {
      try {
        const j = JSON.parse(key);
        email = j.client_email || "";
        key = j.private_key || "";
      } catch {
        return json({ ok: false, error: "服务账号 JSON 解析失败" }, 400);
      }
    }
    if (!email.includes("@") || !key.includes("PRIVATE KEY")) {
      return json({ ok: false, error: "需要 client_email 和 private_key" }, 400);
    }
    store.gcp = { email, key };
    await saveStore(env, store, ["gcp"]);
    return json({ ok: true, gcp: email });
  }
  return json({ ok: false, error: "kind 只能是 duck / gcp" }, 400);
}

async function handlePower(request, env) {
  const store = await loadStore(env, nodesOf(env));
  if (!hasCredentials(saOf(env, store))) {
    return json({ ok: false, error: "未配置 GCP 服务账号" }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const target = String(body.node || "");
  if (target !== "off" && !nodesOf(env).some((n) => n.id === target)) {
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
    return new Response(agentSh(url.origin), {
      headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (path.startsWith("/sub/")) {
    return handleSub(request, env, decodeURIComponent(path.slice(5)));
  }

  if (path === "/api/report" && request.method === "POST") return handleReport(request, env);
  if (path === "/api/ready" && request.method === "POST") return handleReady(request, env);
  if (path === "/api/node/config") return handleNodeConfig(request, env);
  if (path === "/api/node/ack" && request.method === "POST") return handleNodeAck(request, env);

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

  if (path === "/api/rotate") return handleRotate(request, env, url);

  if (path === "/api/dns") {
    const store = await loadStore(env, nodesOf(env));
    const synced = await dnsSync(env, store, { force: true });
    return json({ ok: true, synced, hasToken: Boolean(store.duck && store.duck.token) });
  }
  if (path === "/api/secret" && request.method === "POST") return handleSecret(request, env);

  if (path === "/api/reconcile" && request.method === "POST") {
    const done = await reconcile(env, { force: true });
    return json({ ok: true, done: Boolean(done), state: await buildState(env, { force: true }) });
  }

  if (path === "/") {
    const state = await buildState(env);
    const subUrl = `${url.origin}/sub/${env.SUB_TOKEN}`;
    const rotateUrl = `${url.origin}/api/rotate?k=${encodeURIComponent(env.DASH_KEY)}`;
    headers.set("content-type", "text/html; charset=utf-8");
    return new Response(renderPage(state, subUrl, rotateUrl), { headers });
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
      const store = await loadStore(env, nodesOf(env));
      await reconcile(env);
      await dnsSync(env, store);
      await env.STATE.put("cron:err", "");
    } catch (err) {
      await env.STATE.put("cron:err", String((err && err.message) || err));
    }
  },
};
