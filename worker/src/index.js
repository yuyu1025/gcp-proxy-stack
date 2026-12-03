import { describe, instanceAction, describeOperation, hasCredentials } from "./gcp.js";
import { hasAccessConfig, verifyAccessRequest } from "./access.js";
import { renderPage, renderLogin, renderAccessDenied } from "./ui.js";
import { agentSh } from "./agent.js";
import {
  loadStore,
  saveStore,
  credsOf,
  desiredOf,
  ensureSubToken,
  subTokenOf,
  newUuid,
  newSid,
  hasMasterKey,
  bytesToB64,
} from "./secretstore.js";

const GIB = 1024 ** 3;
const BUSY = ["RUNNING", "STAGING", "PROVISIONING"];
const PBK_RE = /^[A-Za-z0-9+/_-]{32,64}={0,2}$/;
const SWITCH_READY_TIMEOUT_MS = 150000;
const SWITCH_START_TIMEOUT_MS = 300000;
const SWITCH_RETRY_AFTER_MS = 60000;
const SWITCH_TERMINATED_FAIL_MS = 30000;
const RECONCILE_MIN_GAP_MS = 5000;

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
    host: "gcp-tw.example.com",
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
    host: "gcp-jp.example.com",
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
    host: "gcp-sg.example.com",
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

const LEGACY_ADMIN_API = new Set([
  "/api/state",
  "/api/power",
  "/api/dns",
  "/api/secret",
  "/api/reconcile",
  "/api/sub-token",
]);

function authorizedByKey(request, env, url) {
  const key = url.searchParams.get("k") || getCookie(request, "pk");
  return Boolean(env.DASH_KEY) && safeEqual(key, env.DASH_KEY);
}

// 面板与管理接口统一鉴权：
// - 配置了 ACCESS_TEAM_DOMAIN + ACCESS_AUD 时，严格校验 Cloudflare Access JWT（禁止 DASH_KEY 绕过）
// - 未配置 Zero Trust 时，向后兼容 DASH_KEY 口令模式
// - 两者都未配置时，fail-closed 拒绝访问
async function authorizeAdmin(request, env, url) {
  if (hasAccessConfig(env)) {
    const res = await verifyAccessRequest(request, env);
    if (!res.ok) return { ok: false, mode: "access", status: res.status || 401, error: res.error };
    return { ok: true, mode: "access", identity: res.identity, email: res.email };
  }
  if (env.DASH_KEY) {
    if (authorizedByKey(request, env, url)) {
      return { ok: true, mode: "key", identity: "DASH_KEY", email: "" };
    }
    const supplied = url.searchParams.get("k") !== null;
    return { ok: false, mode: "key", status: supplied ? 403 : 401, supplied, error: "口令不正确或未登录" };
  }
  return {
    ok: false,
    mode: "unconfigured",
    status: 503,
    error: "控制面未配置认证：请配置 Cloudflare Zero Trust（ACCESS_TEAM_DOMAIN + ACCESS_AUD）或 DASH_KEY",
  };
}

function sameOriginOk(request, url) {
  const origin = (request.headers.get("origin") || "").trim();
  return !origin || origin === url.origin;
}

// 状态变更类 GET 快捷端点仅允许在旧口令模式下显式 ?k= 鉴权，避免跨站 CSRF
function authorizedMutation(request, env, url, auth) {
  if (request.method === "POST") {
    return auth.mode === "access" ? sameOriginOk(request, url) : true;
  }
  return auth.mode === "key" && safeEqual(url.searchParams.get("k") || "", env.DASH_KEY);
}

function bearer(request) {
  return (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
}

// 每个地区各有一份免费额度（三个地区合计 3 × 200 GB）
const quotaBytes = (env) => Number(env.QUOTA_GIB || 200) * GIB;
const quotaTotal = (env) => quotaBytes(env) * nodesOf(env).length;

// ---------- traffic state（按节点分 key 存储，消除并发上报的 KV 读改写竞态） ----------

const trafficNodeKey = (month, id) => `traffic:${month}:${id}`;

async function readTraffic(env, month, nodes) {
  const [legacy, ...perNode] = await Promise.all([
    env.STATE.get(`traffic:${month}`, "json").catch(() => null),
    ...nodes.map((n) => env.STATE.get(trafficNodeKey(month, n.id), "json").catch(() => null)),
  ]);
  const out = {};
  nodes.forEach((n, i) => {
    const leg = (legacy && legacy[n.id]) || null;
    const cur = perNode[i] || null;
    const lb = Number((leg && leg.b) || 0);
    const cb = Number((cur && cur.b) || 0);
    if (cb >= lb && cur) out[n.id] = { b: cb, ts: Number(cur.ts || 0) };
    else if (leg) out[n.id] = { b: lb, ts: Number(leg.ts || 0) };
  });
  return out;
}

async function readNodeTraffic(env, month, id) {
  const [cur, legacy] = await Promise.all([
    env.STATE.get(trafficNodeKey(month, id), "json").catch(() => null),
    env.STATE.get(`traffic:${month}`, "json").catch(() => null),
  ]);
  const cb = Number((cur && cur.b) || 0);
  const lb = Number((legacy && legacy[id] && legacy[id].b) || 0);
  return Math.max(cb, lb);
}

async function writeNodeTraffic(env, month, id, rec) {
  await env.STATE.put(trafficNodeKey(month, id), JSON.stringify(rec));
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
      `  - name: ${JSON.stringify(e.name)}`,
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
  for (const e of entries) lines.push(`      - ${JSON.stringify(e.name)}`);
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
  const listed = nodesOf(env);
  const quota = quotaBytes(env);
  const totalQuota = quotaTotal(env);

  const [traffic, store] = await Promise.all([readTraffic(env, month, listed), loadStore(env, listed)]);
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
      error: st.error || "",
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
  const [want, cronLast, cronErr] = await Promise.all([
    readWant(env),
    env.STATE.get("cron:last"),
    env.STATE.get("cron:err"),
  ]);
  const switching = isSwitchingWant(want)
    ? {
        node: want.node,
        since: Number(want.since || 0),
        ready: Boolean(want.ready),
        attempts: Number(want.attempts || 1),
        op: want.op || "",
      }
    : null;
  const switchError =
    want && want.state === "failed"
      ? {
          node: want.node,
          since: Number(want.since || 0),
          at: Number(want.done || 0),
          code: want.errorCode || "SWITCH_FAILED",
          message: want.error || "切换失败",
        }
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
    switchError,
    cron: {
      last: Number(cronLast || 0),
      err: cronErr || "",
    },
    secrets: {
      encrypted: Boolean(store.persistent),
      masterKey: hasMasterKey(env),
      broken: store.broken || "",
      gcpFromStore: Boolean(store.gcp && store.gcp.key),
      duck: Boolean(store.duck && store.duck.token),
      sub: {
        issued: Boolean(store.sub && store.sub.token),
        persisted: Boolean(store.sub && store.sub.token && !store.sub.fromEnv),
        issuedAt: Number((store.sub && store.sub.issuedAt) || 0),
      },
      nodes: nodes.reduce((acc, n) => {
        acc[n.id] = { gen: n.gen, pendingGen: n.pendingGen, keyAckedAt: n.keyAckedAt, hasKey: Boolean(n.link) };
        return acc;
      }, {}),
    },
    auth: {
      mode: hasAccessConfig(env) ? "access" : env.DASH_KEY ? "key" : "none",
    },
    controlEnabled: hasCredentials(saOf(env, store)),
    now: Date.now(),
  };
}

// ---------- 滚动切换 ----------

function isSwitchingWant(want) {
  if (!want || want.node === "off") return false;
  if (want.state) return want.state === "switching";
  return !want.done;
}

function failedWant(want, errorCode, error, now = Date.now()) {
  return {
    ...want,
    state: "failed",
    done: now,
    errorCode: String(errorCode || "SWITCH_FAILED"),
    error: String(error || "切换失败"),
  };
}

async function stopOtherNodes(env, sa, nodes, states, targetId) {
  const stopErrors = [];
  await Promise.all(
    nodes.map(async (n, i) => {
      if (n.id === targetId || !BUSY.includes(states[i].status)) return;
      try {
        await instanceAction(env.GCP_PROJECT, sa, n, "stop");
        statusCache.delete(n.id);
      } catch (err) {
        stopErrors.push(`${n.id}: ${String((err && err.message) || err)}`);
      }
    })
  );
  return stopErrors;
}

async function handleNonRunningTarget(env, sa, target, targetState, want, { now, elapsed, allowRetry }) {
  let opInfo = null;
  if (want.op) {
    opInfo = await describeOperation(env.GCP_PROJECT, sa, target.zone, want.op).catch((err) => ({
      status: "ERROR",
      unavailable: true,
      errorCode: "",
      error: String((err && err.message) || err),
    }));
  }

  if (opInfo && !opInfo.unavailable) {
    if (opInfo.status === "DONE" && opInfo.error) {
      const next = failedWant(want, opInfo.errorCode, opInfo.error, now);
      await setWant(env, next);
      return next;
    }
    if (opInfo.status === "PENDING" || opInfo.status === "RUNNING") {
      if (elapsed > SWITCH_START_TIMEOUT_MS) {
        const next = failedWant(want, "START_TIMEOUT", "目标节点启动超时（超过 5 分钟仍未进入 RUNNING）", now);
        await setWant(env, next);
        return next;
      }
      return null;
    }
  }

  if (targetState.status === "MISSING" || targetState.status === "ERROR") {
    const msg =
      targetState.status === "MISSING"
        ? `GCP 实例 ${target.instance}（${target.zone}）不存在`
        : `读取 GCP 实例状态失败：${targetState.error || "ERROR"}`;
    const next = failedWant(want, targetState.status, msg, now);
    await setWant(env, next);
    return next;
  }

  if (elapsed > SWITCH_START_TIMEOUT_MS) {
    const next = failedWant(want, "START_TIMEOUT", "目标节点启动超时（超过 5 分钟仍未进入 RUNNING）", now);
    await setWant(env, next);
    return next;
  }

  if (targetState.status !== "TERMINATED") return null;

  const opAge = now - Number(want.opAt || want.since || now);
  const attempts = Number(want.attempts || (want.retried ? 2 : 1));
  if (attempts >= 2 && opAge > SWITCH_TERMINATED_FAIL_MS) {
    const msg =
      opInfo && opInfo.status === "FORBIDDEN"
        ? `目标节点未能启动（实例仍处于 TERMINATED），可能是 GCP 可用区 ${target.zone} 资源不足；请给服务账号补充 compute.zoneOperations.get 权限以获取精确错误码`
        : `目标节点多次尝试启动后仍处于 TERMINATED，可能是 GCP 可用区 ${target.zone} 资源不足或实例异常`;
    const next = failedWant(want, "START_FAILED", msg, now);
    await setWant(env, next);
    return next;
  }

  if (!allowRetry || attempts >= 2 || opAge <= SWITCH_RETRY_AFTER_MS) return null;

  try {
    const opRes = await instanceAction(env.GCP_PROJECT, sa, target, "start");
    statusCache.delete(target.id);
    if (!opRes.ok) {
      const next = failedWant(want, opRes.errorCode, opRes.error, now);
      await setWant(env, next);
      return next;
    }
    await setWant(env, {
      ...want,
      state: "switching",
      op: opRes.op || want.op || "",
      opAt: now,
      attempts: attempts + 1,
      retried: true,
    });
  } catch (err) {
    const next = failedWant(want, "START_API_ERROR", String((err && err.message) || err), now);
    await setWant(env, next);
    return next;
  }
  return null;
}

let reconcileInFlight = null;

// 目标机 RUNNING + 收到就绪回报（或超时兜底）之后，才去关旧机；切换期间两台同时在跑
async function reconcile(env, opts = {}) {
  if (reconcileInFlight && !opts.force) return reconcileInFlight;
  const task = reconcileImpl(env, opts).finally(() => {
    if (reconcileInFlight === task) reconcileInFlight = null;
  });
  reconcileInFlight = task;
  return task;
}

async function reconcileImpl(env, { force = false, store = null, allowRetry = false, readyNode = "" } = {}) {
  const want = await readWant(env);
  if (!isSwitchingWant(want)) return null;

  if (!force) {
    const last = Number(await env.STATE.get("reconcileAt")) || 0;
    if (Date.now() - last < RECONCILE_MIN_GAP_MS) return null;
    await env.STATE.put("reconcileAt", String(Date.now()));
  }

  const nodes = nodesOf(env);
  const idx = nodes.findIndex((n) => n.id === want.node);
  if (idx < 0) {
    const failed = failedWant(want, "UNKNOWN_NODE", "目标节点已不在当前配置中");
    await setWant(env, failed);
    return failed;
  }
  const target = nodes[idx];

  const st = store || (await loadStore(env, nodes));
  const sa = saOf(env, st);
  if (!hasCredentials(sa)) {
    const failed = failedWant(want, "NO_GCP_CREDENTIALS", "未配置 GCP 服务账号，无法完成切换");
    await setWant(env, failed);
    return failed;
  }

  const states = await Promise.all(nodes.map((n) => nodeStatus(env, st, n, true)));
  const now = Date.now();
  const elapsed = now - Number(want.since || now);

  if (states[idx].status !== "RUNNING") {
    return handleNonRunningTarget(env, sa, target, states[idx], want, { now, elapsed, allowRetry });
  }

  const readyAt = readyNode === target.id ? now : Number(await env.STATE.get(`ready:${target.id}`)) || 0;
  const readyOk = want.ready === true || readyAt >= Number(want.since || 0);
  if (!readyOk && elapsed < SWITCH_READY_TIMEOUT_MS) return null; // 新节点还在开机，旧节点继续服务

  const stopErrors = await stopOtherNodes(env, sa, nodes, states, target.id);
  const doneWant = {
    ...want,
    state: "done",
    done: now,
    ready: readyOk,
    error: "",
    errorCode: "",
    ...(stopErrors.length ? { stopErrors } : {}),
  };
  await setWant(env, doneWant);
  if (stopErrors.length) console.error("stop old nodes failed:", stopErrors.join("; "));
  return doneWant;
}

async function cancelSwitch(env) {
  const want = await readWant(env);
  if (!want) return;
  await setWant(env, {
    ...want,
    state: "cancelled",
    done: Date.now(),
    error: "",
    errorCode: "",
  });
}

async function powerTo(env, target) {
  const nodes = nodesOf(env);
  const st = await loadStore(env, nodes);
  const sa = saOf(env, st);
  const now = Date.now();

  if (target === "off") {
    const states = await Promise.all(nodes.map((n) => nodeStatus(env, st, n, true)));
    await stopOtherNodes(env, sa, nodes, states, "");
    await setWant(env, { node: "off", state: "done", since: now, done: now, error: "", errorCode: "" });
    return;
  }

  const node = nodes.find((n) => n.id === target);
  if (!node) throw new Error("unknown node");
  const st2 = await nodeStatus(env, st, node, true);
  if (st2.status === "MISSING" || st2.status === "ERROR") {
    const msg =
      st2.status === "MISSING"
        ? `GCP 实例 ${node.instance}（${node.zone}）不存在`
        : `读取 GCP 实例状态失败：${st2.error || "ERROR"}`;
    await setWant(env, failedWant({ node: target, since: now, ready: false, attempts: 0 }, st2.status, msg, now));
    throw new Error(msg);
  }

  const isRunning = st2.status === "RUNNING";
  const isBusy = BUSY.includes(st2.status);
  let opName = "";

  if (!isBusy) {
    let opRes;
    try {
      opRes = await instanceAction(env.GCP_PROJECT, sa, node, "start");
    } catch (err) {
      const msg = String((err && err.message) || err);
      await setWant(env, failedWant({ node: target, since: now, ready: false, attempts: 1 }, "START_API_ERROR", msg, now));
      throw err;
    }
    statusCache.delete(node.id);
    if (!opRes.ok) {
      await setWant(env, failedWant({ node: target, since: now, ready: false, op: opRes.op, attempts: 1 }, opRes.errorCode, opRes.error, now));
      throw new Error(opRes.error);
    }
    opName = opRes.op || "";
  }

  // 仅当目标机已经处于 RUNNING 才视为就绪；PROVISIONING/STAGING 仍需等 /api/ready
  await setWant(env, {
    node: target,
    state: "switching",
    since: now,
    done: 0,
    ready: isRunning,
    op: opName,
    opAt: now,
    attempts: isBusy ? 0 : 1,
    error: "",
    errorCode: "",
  });
  if (isRunning) await reconcile(env, { force: true, store: st });
}

// ---------- DuckDNS：由 Worker 按 GCP 上的实际公网 IP 维护 ----------

async function dnsSync(env, store, { force = false } = {}) {
  const duck = store && store.duck && store.duck.token;
  if (!duck) return [];
  const nodes = nodesOf(env);
  // force=false 时复用 12 秒内的 statusCache，避免 cron 紧跟 reconcile 重复拉 GCP API
  const states = await Promise.all(nodes.map((n) => nodeStatus(env, store, n, force)));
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
  const nodes = nodesOf(env);
  const store = await loadStore(env, nodes);
  const expected = subTokenOf(store);
  if (!expected || !safeEqual(token, expected)) return new Response("not found", { status: 404 });

  const month = monthKey();
  const quota = quotaBytes(env);
  const traffic = await readTraffic(env, month, nodes);
  const total = Object.values(traffic).reduce((s, v) => s + Number((v && v.b) || 0), 0);

  const entries = subEntries(quota, traffic, nodes, store);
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
  return new Response(bytesToB64(new TextEncoder().encode(body)), {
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

  const prev = await readNodeTraffic(env, month, node.id);
  const next = { b: Math.max(prev, Math.round(bytes)), ts: Date.now() };
  await writeNodeTraffic(env, month, node.id, next);
  return json({ ok: true, node: node.id, month, bytes: next.b });
}

async function handleReady(request, env, ctx) {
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
  if (ctx) {
    ctx.waitUntil(
      reconcile(env, { force: true, readyNode: node.id }).catch((err) => console.error("reconcile on ready:", err))
    );
  }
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

  const pbk = String(body.pbk || "").trim();
  if (!PBK_RE.test(pbk)) {
    return json({ ok: false, error: "invalid pbk" }, 400);
  }

  const store = await loadStore(env, nodes);
  const rec = store.nodes[id];
  if (!rec) return json({ ok: false, error: "no such node in store" }, 404);
  if (!store.persistent) return json({ ok: false, error: "密钥库不可写" }, 503);

  const gen = Number(body.gen);

  if (rec.next && gen === Number(rec.next.gen)) {
    rec.prev = { uuid: rec.uuid, sid: rec.sid, pbk: rec.pbk };
    rec.uuid = rec.next.uuid;
    rec.sid = rec.next.sid;
    rec.gen = rec.next.gen;
    rec.pbk = pbk;
    rec.keyGen = Number(rec.keyGen || 0) + 1;
    delete rec.next;
  } else if (gen === Number(rec.gen)) {
    const changed = pbk !== rec.pbk;
    rec.pbk = pbk;
    if (changed) rec.keyGen = Number(rec.keyGen || 0) + 1;
  } else {
    return json(
      { ok: false, error: "gen mismatch", gen: rec.gen, pending: rec.next ? rec.next.gen : 0 },
      409
    );
  }

  rec.updatedAt = Date.now();
  store.events = [...(store.events || []), { at: Date.now(), action: "ack", node: id, gen: rec.gen }];
  await saveStore(env, store, ["nodes"]);
  return json({ ok: true, node: id, gen: rec.gen });
}

// 统一轮换所有节点凭据（UUID + short_id），仅由「轮换订阅」触发。
// 若更换 MASTER_KEY 导致旧库解不开，会用新 MASTER_KEY 重建 nodes 分区。
async function rotateAllNodes(env, store, nodes) {
  const rebuilding = !store.persistent;
  const now = Date.now();
  const rotatedNodes = [];
  const targets = nodes.map((n) => n.id);

  for (const id of targets) {
    if (rebuilding || !store.nodes[id]) {
      store.nodes[id] = { uuid: newUuid(), sid: newSid(), pbk: "", gen: 1, keyGen: 0, updatedAt: 0 };
      rotatedNodes.push({ id, gen: 1, rebuilt: true });
    } else {
      const rec = store.nodes[id];
      const base = rec.next || rec;
      rec.next = { uuid: newUuid(), sid: newSid(), pbk: "", gen: Number(base.gen) + 1, at: now };
      rotatedNodes.push({ id, gen: rec.next.gen });
    }
  }
  store.events = [...(store.events || []), { at: now, action: rebuilding ? "rebuild" : "rotate_sub", nodes: targets }];
  await saveStore(env, store, ["nodes"]);
  return { rebuilding, rotatedNodes };
}

// 重启当前运行中的 GCP 节点，触发开机脚本 / proxy-agent 立即拉取新凭据并重生 REALITY 密钥对
async function restartRunningNodes(env, store, nodes) {
  const sa = saOf(env, store);
  if (!hasCredentials(sa)) {
    return { restarted: [], restartErrors: ["未配置 GCP 服务账号，跳过重启当前节点（节点将在 60 秒内由定时任务拉取新凭据）"] };
  }
  const states = await Promise.all(nodes.map((n) => nodeStatus(env, store, n, true)));
  const restarted = [];
  const restartErrors = [];
  await Promise.all(
    nodes.map(async (n, i) => {
      if (states[i].status !== "RUNNING") return;
      try {
        await instanceAction(env.GCP_PROJECT, sa, n, "reset");
        statusCache.delete(n.id);
        restarted.push(n.id);
      } catch (err) {
        restartErrors.push(`${n.id}: ${String((err && err.message) || err)}`);
      }
    })
  );
  return { restarted, restartErrors };
}

async function handleSecret(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  if (!hasMasterKey(env)) {
    return json({ ok: false, error: "缺少合法的 MASTER_KEY" }, 503);
  }
  const store = await loadStore(env, nodesOf(env));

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
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }

  const action = String(body.action || "");
  if (action === "cancel" || action === "dismiss") {
    await cancelSwitch(env);
    return json(await buildState(env, { force: true }));
  }

  const store = await loadStore(env, nodesOf(env));
  if (!hasCredentials(saOf(env, store))) {
    return json({ ok: false, error: "未配置 GCP 服务账号" }, 503);
  }

  const target = String(body.node || "");
  if (target !== "off" && !nodesOf(env).some((n) => n.id === target)) {
    return json({ ok: false, error: "unknown node" }, 400);
  }

  await powerTo(env, target);
  return json(await buildState(env, { force: true }));
}

async function handleSubToken(request, env, url) {
  const nodes = nodesOf(env);
  const store = await loadStore(env, nodes);

  if (request.method === "GET") {
    const sub = store.sub || null;
    return json({
      ok: true,
      issued: Boolean(sub && sub.token),
      persisted: Boolean(sub && sub.token && !sub.fromEnv),
      issuedAt: Number((sub && sub.issuedAt) || 0),
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {}
  const rotate = Boolean(body && body.rotate);

  if (!hasMasterKey(env)) {
    return json({ ok: false, error: "缺少合法的 MASTER_KEY（先给 Worker 设置 32 字节 MASTER_KEY）" }, 503);
  }

  const res = await ensureSubToken(env, store, { rotate });
  const subUrl = `${url.origin}/sub/${res.token}`;

  let rotatedNodes = [];
  let rebuilt = false;
  let restarted = [];
  let restartErrors = [];

  if (rotate) {
    const rot = await rotateAllNodes(env, store, nodes);
    rotatedNodes = rot.rotatedNodes;
    rebuilt = rot.rebuilt;
    const rst = await restartRunningNodes(env, store, nodes);
    restarted = rst.restarted;
    restartErrors = rst.restartErrors;
  }

  return json({
    ok: true,
    issued: true,
    created: res.created,
    migrated: res.migrated,
    rotated: rotate,
    rebuilt,
    token: res.token,
    issuedAt: res.issuedAt,
    url: subUrl,
    clashUrl: `${subUrl}?target=clash`,
    rotatedNodes,
    restarted,
    restartErrors,
  });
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
  if (path === "/api/ready" && request.method === "POST") return handleReady(request, env, ctx);
  if (path === "/api/node/config") return handleNodeConfig(request, env);
  if (path === "/api/node/ack" && request.method === "POST") return handleNodeAck(request, env);

  // 根路径与 /admin 重定向到 /admin/，使 Cloudflare Access 仅需保护单一路径前缀 <host>/admin/*
  if (path === "/" || path === "/admin") {
    const target = new URL("/admin/", url.origin);
    if (!hasAccessConfig(env) && url.search) target.search = url.search;
    return Response.redirect(target.toString(), 302);
  }

  const isAdminPath = path.startsWith("/admin/");
  if (!isAdminPath && !LEGACY_ADMIN_API.has(path)) {
    return new Response("not found", { status: 404 });
  }
  const adminPath = isAdminPath ? path.slice(6) : path;

  const auth = await authorizeAdmin(request, env, url);
  if (!auth.ok) {
    if (adminPath.startsWith("/api/")) {
      return json({ ok: false, error: auth.error || "unauthorized" }, auth.status);
    }
    if (auth.mode === "key") {
      return new Response(renderLogin(auth.supplied), {
        status: auth.status,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return new Response(renderAccessDenied(auth.error), {
      status: auth.status,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const headers = new Headers({ "cache-control": "no-store" });
  const cookieHeader =
    auth.mode === "key" && url.searchParams.get("k")
      ? `pk=${env.DASH_KEY}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`
      : "";
  if (cookieHeader) headers.append("set-cookie", cookieHeader);

  if (adminPath === "/api/state" && request.method === "GET") {
    const state = await buildState(env, { force: url.searchParams.get("force") === "1" });
    if (state.switching && ctx) {
      ctx.waitUntil(reconcile(env, { allowRetry: false }).catch((err) => console.error("reconcile:", err)));
    }
    return json(state, 200, cookieHeader ? { "set-cookie": cookieHeader } : {});
  }

  if (adminPath === "/api/sub-token" && (request.method === "GET" || request.method === "POST")) {
    if (request.method === "POST" && !authorizedMutation(request, env, url, auth)) {
      return json({ ok: false, error: "跨站 POST 请求已拒绝" }, 403);
    }
    return handleSubToken(request, env, url);
  }

  if (adminPath === "/api/power" && request.method === "POST") {
    if (!authorizedMutation(request, env, url, auth)) {
      return json({ ok: false, error: "跨站 POST 请求已拒绝" }, 403);
    }
    return handlePower(request, env);
  }

  if (adminPath === "/api/dns" && (request.method === "POST" || request.method === "GET")) {
    if (!authorizedMutation(request, env, url, auth)) {
      const msg =
        auth.mode === "access"
          ? "Zero Trust 模式下仅允许同源 POST 调用 /admin/api/dns"
          : "GET 强刷 DNS 必须在 URL 中显式提供 ?k=<DASH_KEY>，或改用 POST";
      return json({ ok: false, error: msg }, 403);
    }
    const store = await loadStore(env, nodesOf(env));
    const synced = await dnsSync(env, store, { force: true });
    return json({ ok: true, synced, hasToken: Boolean(store.duck && store.duck.token) });
  }

  if (adminPath === "/api/secret" && request.method === "POST") {
    if (!authorizedMutation(request, env, url, auth)) {
      return json({ ok: false, error: "跨站 POST 请求已拒绝" }, 403);
    }
    return handleSecret(request, env);
  }

  if (adminPath === "/api/reconcile" && request.method === "POST") {
    if (!authorizedMutation(request, env, url, auth)) {
      return json({ ok: false, error: "跨站 POST 请求已拒绝" }, 403);
    }
    const done = await reconcile(env, { force: true });
    return json({ ok: true, done: Boolean(done), state: await buildState(env, { force: true }) });
  }

  if (adminPath === "/" && request.method === "GET") {
    const state = await buildState(env);
    headers.set("content-type", "text/html; charset=utf-8");
    return new Response(renderPage(state, { auth }), { headers });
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
      await reconcile(env, { store, allowRetry: true });
      await dnsSync(env, store, { force: false });
      await env.STATE.put("cron:err", "");
    } catch (err) {
      await env.STATE.put("cron:err", String((err && err.message) || err));
    }
  },
};
