// Cloudflare Zero Trust (Access) JWT 校验（纯 WebCrypto RS256，零外部依赖）。
// 校验 Cf-Access-Jwt-Assertion 请求头（或 CF_Authorization Cookie）的签名、iss、aud、exp、nbf。

const JWKS_TTL_MS = 10 * 60 * 1000;
const REFETCH_COOLDOWN_MS = 15 * 1000;
const CLOCK_SKEW_SEC = 30;

const td = new TextDecoder();
const te = new TextEncoder();

let jwksCache = {
  domain: "",
  fetchedAt: 0,
  keys: new Map(),
};

export function normalizeTeamDomain(raw) {
  return String(raw || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function hasAccessConfig(env) {
  return Boolean(normalizeTeamDomain(env && env.ACCESS_TEAM_DOMAIN) && String((env && env.ACCESS_AUD) || "").trim());
}

function b64urlToBytes(str) {
  const norm = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseJsonSegment(seg) {
  return JSON.parse(td.decode(b64urlToBytes(seg)));
}

function getCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return "";
}

export function extractAccessJwt(request) {
  const hdr = (request.headers.get("cf-access-jwt-assertion") || "").trim();
  if (hdr) return hdr;
  return getCookie(request, "CF_Authorization");
}

async function fetchJwks(domain, fetcher) {
  const res = await fetcher(`https://${domain}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`拉取 Access JWKS 失败（HTTP ${res.status}）`);
  const data = await res.json();
  const list = Array.isArray(data && data.keys) ? data.keys : [];
  const keys = new Map();
  for (const jwk of list) {
    if (!jwk || !jwk.kid || jwk.kty !== "RSA") continue;
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      keys.set(jwk.kid, cryptoKey);
    } catch (err) {
      console.error("导入 Access JWK 失败：", jwk.kid, err.message);
    }
  }
  if (!keys.size) throw new Error("Access JWKS 中未找到可用 RSA 公钥");
  jwksCache = { domain, fetchedAt: Date.now(), keys };
  return keys;
}

async function getVerifyKey(domain, kid, fetcher) {
  const now = Date.now();
  const sameDomain = jwksCache.domain === domain;
  const fresh = sameDomain && now - jwksCache.fetchedAt < JWKS_TTL_MS;

  if (fresh && jwksCache.keys.has(kid)) {
    return jwksCache.keys.get(kid);
  }

  // kid 未命中时允许强制刷新一次（带冷却窗口防伪造 kid 放大请求）
  if (!sameDomain || !fresh || now - jwksCache.fetchedAt >= REFETCH_COOLDOWN_MS) {
    await fetchJwks(domain, fetcher);
  }
  return jwksCache.keys.get(kid) || null;
}

export function resetJwksCache() {
  jwksCache = { domain: "", fetchedAt: 0, keys: new Map() };
}

export async function verifyAccessJwt(token, env, { fetcher = fetch, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const domain = normalizeTeamDomain(env && env.ACCESS_TEAM_DOMAIN);
  const expectedAud = String((env && env.ACCESS_AUD) || "").trim();
  if (!domain || !expectedAud) {
    return { ok: false, status: 503, error: "未配置 ACCESS_TEAM_DOMAIN 或 ACCESS_AUD" };
  }
  if (!token) {
    return { ok: false, status: 401, error: "缺少 Cf-Access-Jwt-Assertion（请通过 Cloudflare Zero Trust 访问）" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: "Access JWT 格式非法" };
  }

  let header;
  let payload;
  try {
    header = parseJsonSegment(parts[0]);
    payload = parseJsonSegment(parts[1]);
  } catch {
    return { ok: false, status: 401, error: "Access JWT 解析失败" };
  }

  if (!header || header.alg !== "RS256" || !header.kid) {
    return { ok: false, status: 401, error: "不支持的 Access JWT 签名算法或缺少 kid" };
  }

  const expectedIss = `https://${domain}`;
  if (payload.iss !== expectedIss) {
    return { ok: false, status: 403, error: "Access JWT issuer 不匹配" };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audList.includes(expectedAud)) {
    return { ok: false, status: 403, error: "Access JWT audience 不匹配" };
  }

  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= nowSec - CLOCK_SKEW_SEC) {
    return { ok: false, status: 401, error: "Access JWT 已过期" };
  }
  if (payload.nbf !== undefined) {
    const nbf = Number(payload.nbf);
    if (!Number.isFinite(nbf) || nbf > nowSec + CLOCK_SKEW_SEC) {
      return { ok: false, status: 401, error: "Access JWT 尚未生效" };
    }
  }

  let key;
  try {
    key = await getVerifyKey(domain, header.kid, fetcher);
  } catch (err) {
    return { ok: false, status: 503, error: err.message };
  }
  if (!key) {
    return { ok: false, status: 401, error: "Access JWT 签名公钥未找到" };
  }

  let valid = false;
  try {
    const sig = b64urlToBytes(parts[2]);
    const data = te.encode(`${parts[0]}.${parts[1]}`);
    valid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sig, data);
  } catch {
    valid = false;
  }
  if (!valid) {
    return { ok: false, status: 403, error: "Access JWT 签名校验失败" };
  }

  const email = String(payload.email || "").trim();
  const commonName = String(payload.common_name || "").trim();
  const identity = email || commonName || String(payload.sub || "access-user");
  return {
    ok: true,
    email,
    identity,
    type: String(payload.type || "app"),
    payload,
  };
}

export async function verifyAccessRequest(request, env, opts) {
  return verifyAccessJwt(extractAccessJwt(request), env, opts);
}
