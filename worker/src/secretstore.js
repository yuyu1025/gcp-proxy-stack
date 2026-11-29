// 加密密钥库：Worker secret 里只放一把 AES-256-GCM 主密钥，KV 里存的全是密文。
// 内容：每个节点的 UUID / short_id / Reality 公钥，GCP 服务账号，DuckDNS token。
// 节点自己生成并保存私钥，Worker 只拿得到公钥 —— 即使 KV 泄露也拿不到能冒充节点的东西。
//
// 分成三个区（nodes / gcp / duck）分别落盘：KV 没有 CAS，读改写不同区时不会互相覆盖。

const K = { nodes: "sec:nodes:v1", gcp: "sec:gcp:v1", duck: "sec:duck:v1", legacy: "sec:v1" };
const te = new TextEncoder();
const td = new TextDecoder();

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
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

function blank() {
  return { v: 2, nodes: {}, gcp: null, duck: null, events: [] };
}

// 老部署的兜底：从 VLESS_* / GCP_SA_* / DUCK_TOKEN 这些 Worker secret 拼一份内存库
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
  st.persistent = false;
  return st;
}

function fill(st, nodes) {
  for (const n of nodes) {
    if (!st.nodes[n.id]) {
      st.nodes[n.id] = { uuid: newUuid(), sid: newSid(), pbk: "", gen: 1, keyGen: 0, updatedAt: 0 };
    }
  }
  return st;
}

export async function loadStore(env, nodes) {
  const st = fromEnv(env, nodes);
  let found = false;
  try {
    const [nb, gb, db] = await Promise.all([
      readBlob(env, K.nodes),
      readBlob(env, K.gcp),
      readBlob(env, K.duck),
    ]);
    if (nb && nb.ct) {
      const v = await unseal(env, nb);
      if (v && v.nodes) {
        st.nodes = v.nodes;
        st.events = v.events || [];
        found = true;
      }
    }
    if (gb && gb.ct) {
      const v = await unseal(env, gb);
      if (v) {
        st.gcp = v;
        found = true;
      }
    }
    if (db && db.ct) {
      const v = await unseal(env, db);
      if (v) {
        st.duck = v;
        found = true;
      }
    }

    // 旧版单块存储：读出来顺手迁到分区结构
    if (!found) {
      const legacy = await readBlob(env, K.legacy);
      if (legacy && legacy.ct) {
        const v = await unseal(env, legacy);
        if (v && v.nodes) {
          st.nodes = v.nodes;
          st.events = v.events || [];
          if (v.gcp) st.gcp = v.gcp;
          if (v.duck) st.duck = v.duck;
          found = true;
          st.migrated = true;
          await saveStore(env, st, ["nodes", "gcp", "duck"]);
        }
      }
    }
  } catch (err) {
    console.error("密钥库读取失败：", err.message);
    st.broken = err.message;
    return fill(st, nodes);
  }

  if (found) {
    st.persistent = true;
    return fill(st, nodes);
  }

  // 全新部署：用环境变量里的种子建库
  if (hasMasterKey(env) && Object.keys(st.nodes).length) {
    try {
      await saveStore(env, st, ["nodes", "gcp", "duck"]);
      st.persistent = true;
      st.migrated = true;
    } catch (err) {
      st.broken = err.message;
    }
  }
  return fill(st, nodes);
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
  await Promise.all(jobs);
  st.persistent = true;
  return st;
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
