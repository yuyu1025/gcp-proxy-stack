// 加密密钥库：Worker secret 里只放一把 AES-256-GCM 主密钥，KV 里存的全是密文。
// 内容：每个节点的 UUID / short_id / Reality 公钥，GCP 服务账号，DuckDNS token，以及订阅链接 token。
// 节点自己生成并保存私钥，Worker 只拿得到公钥 —— 即使 KV 泄露也拿不到能冒充节点的东西。
//
// 分成四个区（nodes / gcp / duck / sub）分别落盘：KV 没有 CAS，读改写不同区时不会互相覆盖。

const K = {
  nodes: "sec:nodes:v1",
  gcp: "sec:gcp:v1",
  duck: "sec:duck:v1",
  sub: "sec:sub:v1",
  legacy: "sec:v1",
};
const te = new TextEncoder();
const td = new TextDecoder();

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < arr.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

let cachedKey = { raw: "", key: null };

export function hasMasterKey(env) {
  try {
    const raw = (env.MASTER_KEY || "").trim();
    if (!raw) return false;
    const len = /^[0-9a-f]{64}$/i.test(raw) ? 32 : b64ToBytes(raw).length;
    return len === 32;
  } catch {
    return false;
  }
}

async function masterKey(env) {
  const raw = (env.MASTER_KEY || "").trim();
  if (!raw) throw new Error("缺少 MASTER_KEY");
  if (cachedKey.raw === raw) return cachedKey.key;
  const bytes = /^[0-9a-f]{64}$/i.test(raw) ? hexToBytes(raw) : b64ToBytes(raw);
  if (bytes.length !== 32) throw new Error("MASTER_KEY 必须是 32 字节（base64 或 64 位 hex）");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  cachedKey = { raw, key };
  return key;
}

async function seal(env, obj) {
  const key = await masterKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(JSON.stringify(obj)));
  return { v: 1, iv: bytesToB64(iv), ct: bytesToB64(ct), at: Date.now() };
}

async function unseal(env, blob) {
  if (!blob || !blob.ct || !blob.iv) return null;
  const key = await masterKey(env);
  const buf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(blob.iv) }, key, b64ToBytes(blob.ct));
  return JSON.parse(td.decode(buf));
}

async function readBlob(env, key) {
  try {
    return await env.STATE.get(key, "json");
  } catch {
    return null;
  }
}

export const newUuid = () => crypto.randomUUID();
export const newSid = () => {
  const b = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};
export const newSubToken = () =>
  bytesToB64(crypto.getRandomValues(new Uint8Array(24)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function blank() {
  return { v: 2, nodes: {}, gcp: null, duck: null, sub: null, events: [], persistent: false, broken: "" };
}

// 老部署的兜底：从 VLESS_* / GCP_SA_* / DUCK_TOKEN / SUB_TOKEN 这些 Worker secret 拼一份内存种子
function fromEnv(env, nodes) {
  const st = blank();
  const uuid = env.VLESS_UUID;
  if (uuid) {
    for (const n of nodes) {
      st.nodes[n.id] = { uuid, sid: env.VLESS_SID || "", pbk: env.VLESS_PBK || "", gen: 1, keyGen: 1, updatedAt: 0 };
    }
  }
  if (env.GCP_SA_EMAIL && env.GCP_SA_KEY) st.gcp = { email: env.GCP_SA_EMAIL, key: env.GCP_SA_KEY };
  if (env.DUCK_TOKEN) st.duck = { token: env.DUCK_TOKEN };
  if (env.SUB_TOKEN && String(env.SUB_TOKEN).trim()) {
    st.sub = { token: String(env.SUB_TOKEN).trim(), issuedAt: 0, fromEnv: true };
  }
  return st;
}

function fill(st, nodes) {
  let added = false;
  for (const n of nodes) {
    if (!st.nodes[n.id]) {
      st.nodes[n.id] = { uuid: newUuid(), sid: newSid(), pbk: "", gen: 1, keyGen: 0, updatedAt: 0 };
      added = true;
    }
  }
  st._added = added;
  return st;
}

export async function loadStore(env, nodes) {
  const st = fromEnv(env, nodes);
  let foundNodes = false;
  let foundAny = false;
  const brokenParts = [];

  const [nb, gb, db, sb] = await Promise.all([
    readBlob(env, K.nodes),
    readBlob(env, K.gcp),
    readBlob(env, K.duck),
    readBlob(env, K.sub),
  ]);

  // 按区独立解密：单个分区损坏不会阻断其余分区的读取
  if (nb && nb.ct) {
    try {
      const v = await unseal(env, nb);
      if (v && v.nodes) {
        st.nodes = v.nodes;
        st.events = v.events || [];
        foundNodes = true;
        foundAny = true;
      }
    } catch (err) {
      console.error("密钥库 nodes 区解密失败：", err.message);
      brokenParts.push(`nodes: ${err.message}`);
    }
  }

  if (gb && gb.ct) {
    try {
      const v = await unseal(env, gb);
      if (v && v.email && v.key) st.gcp = v;
      foundAny = true;
    } catch (err) {
      console.error("密钥库 gcp 区解密失败：", err.message);
      brokenParts.push(`gcp: ${err.message}`);
    }
  }

  if (db && db.ct) {
    try {
      const v = await unseal(env, db);
      if (v && v.token) st.duck = v;
      foundAny = true;
    } catch (err) {
      console.error("密钥库 duck 区解密失败：", err.message);
      brokenParts.push(`duck: ${err.message}`);
    }
  }

  if (sb && sb.ct) {
    try {
      const v = await unseal(env, sb);
      if (v && v.token) {
        st.sub = { token: String(v.token), issuedAt: Number(v.issuedAt || 0), fromEnv: false };
      }
      foundAny = true;
    } catch (err) {
      console.error("密钥库 sub 区解密失败：", err.message);
      brokenParts.push(`sub: ${err.message}`);
    }
  }

  // 旧版单块存储：读出来顺手迁到分区结构
  if (!foundAny && !brokenParts.length) {
    const legacy = await readBlob(env, K.legacy);
    if (legacy && legacy.ct) {
      try {
        const v = await unseal(env, legacy);
        if (v && v.nodes) {
          st.nodes = v.nodes;
          st.events = v.events || [];
          if (v.gcp && v.gcp.email && v.gcp.key) st.gcp = v.gcp;
          if (v.duck && v.duck.token) st.duck = v.duck;
          foundNodes = true;
          foundAny = true;
          st.migrated = true;
          fill(st, nodes);
          await saveStore(env, st, ["nodes", "gcp", "duck"]);
          return st;
        }
      } catch (err) {
        console.error("旧密钥库解密失败：", err.message);
        brokenParts.push(`legacy: ${err.message}`);
      }
    }
  }

  if (brokenParts.length) {
    st.broken = `密钥库解不开（${brokenParts.join("; ")}）`;
  }

  fill(st, nodes);

  if (foundNodes) {
    st.persistent = true;
    // 如果 NODES_JSON 新增了节点，补写一次 nodes 区，避免新节点每次拿到随机凭据
    if (st._added && hasMasterKey(env)) {
      await saveStore(env, st, ["nodes"]).catch((err) => {
        console.error("补写新增节点凭据失败：", err.message);
      });
    }
    return st;
  }

  // 全新部署（KV 为空且无解密异常）：生成初始节点凭据并加密落盘
  if (!st.broken && hasMasterKey(env)) {
    try {
      const parts = ["nodes"];
      if (st.gcp) parts.push("gcp");
      if (st.duck) parts.push("duck");
      await saveStore(env, st, parts);
      st.persistent = true;
      st.migrated = true;
    } catch (err) {
      st.broken = err.message;
    }
  }

  return st;
}

// parts 指定只写哪几个区，避免不同区的读改写互相覆盖
export async function saveStore(env, st, parts = ["nodes", "gcp", "duck"]) {
  const jobs = [];
  if (parts.includes("nodes")) {
    const payload = { nodes: st.nodes || {}, events: (st.events || []).slice(-20) };
    jobs.push(env.STATE.put(K.nodes, JSON.stringify(await seal(env, payload))));
  }
  if (parts.includes("gcp")) {
    jobs.push(env.STATE.put(K.gcp, JSON.stringify(await seal(env, st.gcp || {}))));
  }
  if (parts.includes("duck")) {
    jobs.push(env.STATE.put(K.duck, JSON.stringify(await seal(env, st.duck || {}))));
  }
  if (parts.includes("sub")) {
    const sub = st.sub && st.sub.token ? { token: st.sub.token, issuedAt: Number(st.sub.issuedAt || Date.now()) } : {};
    jobs.push(env.STATE.put(K.sub, JSON.stringify(await seal(env, sub))));
  }
  await Promise.all(jobs);
  if (parts.includes("nodes")) st.persistent = true;
  return st;
}

// 订阅 Token：首次获取时签发并用 MASTER_KEY（AES-256-GCM）加密落盘到 KV sec:sub:v1。
// - 若 KV 已有密文且 rotate=false，直接返回解密后的现有 Token；
// - 若 KV 尚无密文但旧部署有 SUB_TOKEN secret 且 rotate=false，顺手加密迁入 KV（避免老客户端断连）；
// - 若全新部署（无 KV、无旧 secret）或 rotate=true，新签发 24 字节随机 URL-safe Token 并加密存库。
export async function ensureSubToken(env, st, { rotate = false } = {}) {
  if (!hasMasterKey(env)) {
    throw new Error("缺少合法的 MASTER_KEY（先给 Worker 设置 32 字节 MASTER_KEY）");
  }
  if (!rotate && st.sub && st.sub.token && !st.sub.fromEnv) {
    return { token: st.sub.token, issuedAt: Number(st.sub.issuedAt || 0), created: false, migrated: false };
  }
  const now = Date.now();
  if (!rotate && st.sub && st.sub.token && st.sub.fromEnv) {
    st.sub = { token: st.sub.token, issuedAt: now, fromEnv: false };
    await saveStore(env, st, ["sub"]);
    return { token: st.sub.token, issuedAt: now, created: false, migrated: true };
  }
  const token = newSubToken();
  st.sub = { token, issuedAt: now, fromEnv: false };
  await saveStore(env, st, ["sub"]);
  return { token, issuedAt: now, created: true, migrated: false };
}

export function subTokenOf(st) {
  return (st && st.sub && st.sub.token) || "";
}

// 订阅要用的是"已经被节点确认过的"凭据；pending 只给节点看
export function credsOf(st, id) {
  const r = st && st.nodes && st.nodes[id];
  if (!r || !r.uuid || !r.pbk) return null;
  return { uuid: r.uuid, sid: r.sid, pbk: r.pbk, gen: r.gen };
}

// 节点应该切到的目标凭据：有 pending 就用 pending
export function desiredOf(st, id) {
  const r = st && st.nodes && st.nodes[id];
  if (!r) return null;
  const w = r.next || r;
  return { uuid: w.uuid, sid: w.sid, pbk: w.pbk || "", gen: w.gen, pending: Boolean(r.next) };
}
