// GCP 实例控制：用服务账号 JWT 直连 Compute Engine API
// 服务账号可以从加密密钥库里取（sa 参数），不再依赖 Worker secret。
const SCOPE = "https://www.googleapis.com/auth/compute";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

let tokenCache = { email: "", key: "", value: "", exp: 0 };

function b64url(bytes) {
  let s = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlText(str) {
  return b64url(new TextEncoder().encode(str));
}

async function importPrivateKey(pem) {
  const body = pem
    .replace(/\\n/g, "\n")
    .replace(/-----[^-]+-----/g, "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

export async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.email === sa.email && tokenCache.key === sa.key && tokenCache.value && tokenCache.exp - 120 > now) {
    return tokenCache.value;
  }

  const header = b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64urlText(
    JSON.stringify({
      iss: sa.email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })
  );
  const key = await importPrivateKey(sa.key);
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${claim}`)
  );
  const assertion = `${header}.${claim}.${b64url(new Uint8Array(sig))}`;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) {
    throw new Error(`gcp token: ${res.status} ${(await res.text()).slice(0, 180)}`);
  }
  const data = await res.json();
  tokenCache = { email: sa.email, key: sa.key, value: data.access_token, exp: now + (data.expires_in || 3600) };
  return tokenCache.value;
}

function instanceUrl(project, node) {
  return `https://compute.googleapis.com/compute/v1/projects/${project}/zones/${node.zone}/instances/${node.instance}`;
}

export async function describe(project, sa, node) {
  const token = await accessToken(sa);
  const res = await fetch(instanceUrl(project, node), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return { status: "MISSING", ip: null };
  if (!res.ok) throw new Error(`describe ${node.instance}: ${res.status}`);
  const j = await res.json();
  const nic = j.networkInterfaces && j.networkInterfaces[0];
  const ip = nic && nic.accessConfigs && nic.accessConfigs[0] && nic.accessConfigs[0].natIP;
  return { status: j.status || "UNKNOWN", ip: ip || null };
}

export async function instanceAction(project, sa, node, op) {
  const token = await accessToken(sa);
  const res = await fetch(`${instanceUrl(project, node)}/${op}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-length": "0" },
  });
  if (!res.ok) {
    throw new Error(`${op} ${node.instance}: ${res.status} ${(await res.text()).slice(0, 160)}`);
  }
  return true;
}

export function hasCredentials(sa) {
  return Boolean(sa && sa.email && sa.key);
}
