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

function zoneOperationUrl(project, zone, opName) {
  return `https://compute.googleapis.com/compute/v1/projects/${project}/zones/${zone}/operations/${encodeURIComponent(opName)}`;
}

function parseOperationError(op, zone) {
  const first = op && op.error && Array.isArray(op.error.errors) ? op.error.errors[0] : null;
  if (first) {
    const code = String(first.code || op.httpErrorMessage || "OPERATION_FAILED");
    const rawMsg = String(first.message || op.httpErrorMessage || "").trim();
    const details = Array.isArray(first.errorDetails) ? first.errorDetails : [];
    const info = details.find((d) => d && d.errorInfo && d.errorInfo.metadatas);
    const vmType = String((info && info.errorInfo.metadatas.vmType) || "").trim();
    const errZone = String((info && info.errorInfo.metadatas.zone) || zone || "").trim();

    if (code === "ZONE_RESOURCE_POOL_EXHAUSTED" || code === "ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS") {
      const targetDesc = errZone
        ? `可用区 ${errZone}${vmType ? ` 的 ${vmType}` : ""}`
        : vmType
          ? `机型 ${vmType}`
          : "目标可用区";
      return {
        errorCode: code,
        error: `GCP ${targetDesc} 资源池已耗尽（${code}），请稍后重试、切换其他节点，或更换机型/可用区`,
      };
    }
    if (code === "QUOTA_EXCEEDED") {
      return {
        errorCode: code,
        error: `GCP 配额不足（${code}）${rawMsg ? `：${rawMsg.slice(0, 180)}` : ""}`,
      };
    }
    return {
      errorCode: code,
      error: `${code}${rawMsg ? `：${rawMsg.slice(0, 180)}` : ""}`,
    };
  }
  if (op && Number(op.httpErrorStatusCode) >= 400) {
    const code = String(op.httpErrorMessage || `HTTP_${op.httpErrorStatusCode}`);
    return {
      errorCode: code,
      error: `GCP 操作失败（HTTP ${op.httpErrorStatusCode}${op.httpErrorMessage ? ` ${op.httpErrorMessage}` : ""}）`,
    };
  }
  return { errorCode: "", error: "" };
}

function parseApiError(text, fallback) {
  try {
    const j = JSON.parse(text);
    const e = j && j.error;
    if (e && e.message) return String(e.message).slice(0, 200);
  } catch {}
  return String(text || fallback || "").slice(0, 180);
}

export async function describe(project, sa, node) {
  const token = await accessToken(sa);
  const res = await fetch(instanceUrl(project, node), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return { status: "MISSING", ip: null };
  if (!res.ok) {
    const msg = parseApiError(await res.text(), `HTTP ${res.status}`);
    throw new Error(`describe ${node.instance}: ${res.status} ${msg}`);
  }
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
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${op} ${node.instance}: ${res.status} ${parseApiError(text, res.statusText)}`);
  }
  let j = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {}
  const parsed = parseOperationError(j, node.zone);
  return {
    ok: !parsed.error,
    op: String((j && j.name) || ""),
    status: String((j && j.status) || ""),
    errorCode: parsed.errorCode,
    error: parsed.error,
  };
}

export async function describeOperation(project, sa, zone, opName) {
  if (!zone || !opName) {
    return { status: "UNKNOWN", unavailable: true, errorCode: "", error: "" };
  }
  const token = await accessToken(sa);
  const res = await fetch(zoneOperationUrl(project, zone, opName), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 403) {
    return { status: "FORBIDDEN", unavailable: true, errorCode: "", error: "" };
  }
  if (res.status === 404) {
    return { status: "MISSING", unavailable: true, errorCode: "", error: "" };
  }
  if (!res.ok) {
    const msg = parseApiError(await res.text(), `HTTP ${res.status}`);
    throw new Error(`operation ${opName}: ${res.status} ${msg}`);
  }
  const j = await res.json();
  const parsed = parseOperationError(j, zone);
  return {
    status: String(j.status || "UNKNOWN"),
    unavailable: false,
    httpErrorStatusCode: Number(j.httpErrorStatusCode || 0),
    errorCode: parsed.errorCode,
    error: parsed.error,
  };
}

export function hasCredentials(sa) {
  return Boolean(sa && sa.email && sa.key);
}
