const STYLE = `
  :root{
    --bg:#070a0f; --panel:rgba(255,255,255,.045); --line:rgba(255,255,255,.08);
    --text:#e8eef5; --muted:#8a99a8; --accent:#34d399; --accent2:#22d3ee;
    --warn:#fbbf24; --danger:#fb7185;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html{background:#070a0f}
  body{
    min-height:100vh; background:var(--bg); color:var(--text);
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
    -webkit-font-smoothing:antialiased;
    background-image:radial-gradient(1100px 520px at 20% -10%,rgba(34,211,238,.14),transparent 60%),
                     radial-gradient(900px 460px at 95% 0%,rgba(52,211,153,.10),transparent 55%);
    background-repeat:no-repeat;
  }
  .wrap{max-width:1040px;margin:0 auto;padding:34px 22px 60px}
  header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:26px}
  .brand{display:flex;align-items:center;gap:10px;font-size:17px;font-weight:600;letter-spacing:.2px}
  .brand .dot{width:9px;height:9px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 4px rgba(52,211,153,.14)}
  .meta{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:13px}
  .meta .chip{border:1px solid var(--line);border-radius:999px;padding:5px 11px;background:var(--panel)}
  .meta button{border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:999px;padding:6px 13px;font-size:13px;cursor:pointer;transition:.18s}
  .meta button:hover{border-color:rgba(255,255,255,.2);background:rgba(255,255,255,.08)}

  .banner{display:flex;align-items:center;gap:10px;margin:-8px 0 22px;padding:11px 15px;border-radius:12px;
    border:1px solid rgba(251,191,36,.28);background:rgba(251,191,36,.08);color:#fcd34d;font-size:13px;line-height:1.5}
  .banner.err{border-color:rgba(251,113,133,.32);background:rgba(251,113,133,.10);color:#fda4af;margin:0 0 14px}
  #banner.err{margin:-8px 0 22px}
  .banner[hidden]{display:none}
  .banner b{color:#fde68a;font-weight:600}
  .banner.err b{color:#fecdd3}
  .banner .bmsg{flex:1;min-width:0;word-break:break-word}
  .banner .bact{margin-left:auto;flex:none;border:1px solid currentColor;background:transparent;color:inherit;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;opacity:.88;transition:.18s}
  .banner .bact:hover{opacity:1;background:rgba(255,255,255,.08)}
  .banner .spin{width:12px;height:12px;border-radius:50%;border:2px solid rgba(251,191,36,.3);border-top-color:#fbbf24;animation:sp .8s linear infinite;flex:none}
  @keyframes sp{to{transform:rotate(360deg)}}

  .hero{
    display:grid;grid-template-columns:1.55fr 1fr;gap:22px;
    border:1px solid var(--line);border-radius:20px;padding:24px 26px;background:var(--panel);
    backdrop-filter:blur(8px);margin-bottom:26px;
  }
  .label{font-size:12.5px;color:var(--muted);letter-spacing:.4px;text-transform:uppercase}
  .big{display:flex;align-items:baseline;gap:8px;margin:10px 0 6px}
  .big #used{font-size:46px;font-weight:650;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:-1px}
  .big .unit{font-size:15px;color:var(--muted);font-weight:500}
  .subline{font-size:13.5px;color:var(--muted)}
  .subline b{color:var(--text);font-variant-numeric:tabular-nums;font-weight:600}
  .bar{position:relative;height:10px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden;margin:16px 0 8px}
  .bar .fill{height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#22d3ee,#34d399);transition:width .6s cubic-bezier(.4,0,.2,1)}
  .bar .fill.warn{background:linear-gradient(90deg,#fbbf24,#fb923c)}
  .bar .fill.danger{background:linear-gradient(90deg,#fb7185,#ef4444)}
  .pct{font-size:12.5px;color:var(--muted);font-variant-numeric:tabular-nums}
  .side{display:flex;flex-direction:column;gap:12px;justify-content:center;border-left:1px solid var(--line);padding-left:22px}
  .kv{display:flex;justify-content:space-between;gap:10px;font-size:13px;color:var(--muted)}
  .kv b{color:var(--text);font-weight:550;font-variant-numeric:tabular-nums}
  .kill{align-self:flex-start;margin-top:6px;border:1px solid rgba(251,113,133,.3);color:#fb7185;background:rgba(251,113,133,.07);border-radius:9px;padding:6px 12px;font-size:12.5px;cursor:pointer;transition:.18s}
  .kill:hover{background:rgba(251,113,133,.14)}

  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:26px}
  .node{
    border:1px solid var(--line);border-radius:18px;padding:18px;background:linear-gradient(165deg,rgba(255,255,255,.055),rgba(255,255,255,.015));
    display:flex;flex-direction:column;gap:14px;transition:border-color .25s,transform .25s,box-shadow .25s;
  }
  .node:hover{transform:translateY(-2px);border-color:rgba(255,255,255,.16)}
  .node.on{border-color:rgba(52,211,153,.42);box-shadow:0 0 0 1px rgba(52,211,153,.12),0 14px 40px -22px rgba(52,211,153,.5)}
  .nhead{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
  .flag{width:34px;height:24px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;letter-spacing:.5px;background:rgba(255,255,255,.08);color:#cbd5e1;flex:none}
  .node.on .flag{background:rgba(52,211,153,.16);color:#6ee7b7}
  .nname{font-size:15px;font-weight:600;margin-top:2px}
  .nhost{font-size:11.5px;color:var(--muted);margin-top:3px;word-break:break-all}
  .pill{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;border-radius:999px;padding:4px 9px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
  .pill i{width:6px;height:6px;border-radius:50%;background:currentColor;display:block}
  .pill.ok{color:#34d399;border-color:rgba(52,211,153,.35);background:rgba(52,211,153,.08)}
  .pill.wait{color:#fbbf24;border-color:rgba(251,191,36,.3);background:rgba(251,191,36,.07)}
  .pill.bad{color:#fb7185;border-color:rgba(251,113,133,.3);background:rgba(251,113,133,.07)}
  .nstat{font-size:12.5px;color:var(--muted);display:flex;justify-content:space-between}
  .nstat b{color:var(--text);font-variant-numeric:tabular-nums;font-weight:550}
  .nstat .pc{color:var(--muted);font-weight:400;font-size:11.5px;margin-left:5px;font-style:normal}
  .nbar{height:6px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden}
  .nbar div{height:100%;width:0;border-radius:999px;background:linear-gradient(90deg,#22d3ee,#34d399);transition:width .5s}
  .nbar div.warn{background:linear-gradient(90deg,#fbbf24,#fb923c)}
  .nbar div.danger{background:linear-gradient(90deg,#fb7185,#ef4444)}
  .nleft{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--muted);margin-top:-7px;font-variant-numeric:tabular-nums}
  .nleft b{color:#a7f3d0;font-weight:550}
  .acts{display:flex;gap:8px;margin-top:2px}
  .btn{border-radius:10px;padding:9px 12px;font-size:13px;cursor:pointer;border:1px solid var(--line);background:var(--panel);color:var(--text);transition:.18s;flex:1;font-weight:500}
  .btn:hover:not(:disabled){background:rgba(255,255,255,.09);border-color:rgba(255,255,255,.2)}
  .btn.primary{background:linear-gradient(135deg,rgba(34,211,238,.18),rgba(52,211,153,.18));border-color:rgba(52,211,153,.35);color:#a7f3d0}
  .btn.primary:hover:not(:disabled){background:linear-gradient(135deg,rgba(34,211,238,.28),rgba(52,211,153,.28))}
  .btn:disabled{opacity:.5;cursor:default}
  .btn.ghost{flex:0 0 auto}

  .subbox{border:1px solid var(--line);border-radius:18px;padding:20px 22px;background:var(--panel)}
  .subbox h2{font-size:13px;font-weight:600;color:var(--muted);letter-spacing:.4px;text-transform:uppercase;margin-bottom:12px}
  .subrow{display:flex;gap:8px;flex-wrap:wrap}
  .subrow input{flex:1 1 320px;min-width:0;background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:#cbd5e1;font-size:12.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .subrow a{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:10px;padding:0 14px;font-size:13px;color:var(--text);text-decoration:none;background:var(--panel);transition:.18s}
  .subrow a:hover{background:rgba(255,255,255,.09)}
  .tip{margin-top:12px;font-size:12.5px;color:var(--muted);line-height:1.7}
  .tip code{background:rgba(255,255,255,.07);padding:1px 5px;border-radius:4px;font-family:ui-monospace,Menlo,monospace;font-size:11.5px}

  .subrow textarea{flex:1 1 320px;min-width:0;background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:#cbd5e1;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;resize:vertical}
  .adv{margin-top:14px;border-top:1px solid var(--line);padding-top:12px}
  .adv summary{cursor:pointer;font-size:12.5px;color:var(--muted)}
  .adv summary:hover{color:var(--text)}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
  .genrow{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 14px}
  .genrow .cell{border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:rgba(255,255,255,.03)}
  .genrow .cell .k{font-size:11.5px;color:var(--muted)}
  .genrow .cell .v{font-size:13px;font-variant-numeric:tabular-nums;margin-top:3px}
  .genrow .cell .v em{font-style:normal;color:#fbbf24;font-size:11.5px;margin-left:4px}
  @media (max-width:820px){.genrow{grid-template-columns:1fr}}

  #toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,20px);background:rgba(20,26,34,.96);border:1px solid var(--line);color:var(--text);padding:10px 16px;border-radius:11px;font-size:13px;opacity:0;pointer-events:none;transition:.25s;z-index:60;box-shadow:0 18px 40px -18px #000}
  #toast.show{opacity:1;transform:translate(-50%,0)}

  @media (max-width:820px){
    .hero{grid-template-columns:1fr;padding:20px}
    .side{border-left:0;border-top:1px solid var(--line);padding-left:0;padding-top:14px}
    .grid{grid-template-columns:1fr}
    .big #used{font-size:38px}
  }
`;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function card(n, quota) {
  const pct = quota ? Math.min(100, (n.bytes / quota) * 100) : 0;
  const quotaGb = Math.round(quota / 1024 ** 3);
  return `<article class="node" data-id="${esc(n.id)}">
      <div class="nhead">
        <div style="display:flex;gap:10px;align-items:flex-start">
          <span class="flag">${esc(n.flag)}</span>
          <div>
            <div class="nname">${esc(n.name)}</div>
            <div class="nhost">${esc(n.host)}</div>
          </div>
        </div>
        <span class="pill" data-role="pill"><i></i><span data-role="statustext">-</span></span>
      </div>
      <div class="nstat"><span>本月用量 / ${quotaGb} GB</span><b><span data-role="bytes">-</span><em class="pc" data-role="share">0%</em></b></div>
      <div class="nbar"><div data-role="bar" style="width:${pct.toFixed(2)}%"></div></div>
      <div class="nleft"><span>本区剩余</span><b data-role="nleft">-</b></div>
      <div class="acts">
        <button class="btn primary" data-role="power" data-node="${esc(n.id)}">启动</button>
        <button class="btn ghost" data-role="copy" data-link="${esc(n.link)}"${n.link ? "" : " disabled"}>复制链接</button>
      </div>
    </article>`;
}

export function renderPage(state, { auth = {} } = {}) {
  const sec = state.secrets || { nodes: {}, sub: {} };
  const subMeta = sec.sub || {};
  const genCells = state.nodes
    .map((n) => {
      const s = (sec.nodes || {})[n.id] || {};
      const pend = s.pendingGen ? `<em>→ ${esc(s.pendingGen)} 待生效</em>` : "";
      const keyState = s.hasKey ? "" : "<em>待节点回报公钥</em>";
      return `<div class="cell" data-gen-id="${esc(n.id)}"><div class="k">${esc(n.cn)}</div><div class="v">gen ${esc(s.gen || "-")}${pend || keyState}</div></div>`;
    })
    .join("");
  const chip = (id, ok, text) => `<span class="pill ${ok ? "ok" : "bad"}" data-chip="${esc(id)}"><i></i><span>${esc(text)}</span></span>`;
  const authLabel =
    auth.mode === "access"
      ? `Zero Trust${auth.identity ? " · " + auth.identity : ""}`
      : "口令模式";
  const quota = state.quota;
  const totalQuota = state.quotaTotal || quota * state.nodes.length;
  const usedGb = state.total / 1024 ** 3;
  const totalQuotaGb = totalQuota / 1024 ** 3;
  const perQuotaGb = quota / 1024 ** 3;
  const leftGb = Math.max(0, totalQuota - state.total) / 1024 ** 3;
  const pct = totalQuota ? Math.min(100, (state.total / totalQuota) * 100) : 0;
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const fmtDate = (d) =>
    `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  const subPlaceholder = subMeta.issued
    ? "已使用 MASTER_KEY 加密存库，点击「获取订阅链接」解密显示"
    : "尚未签发订阅 Token，点击「首次签发并获取」生成并加密存库";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>GCP 节点控制台</title>
<style>${STYLE}</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand"><span class="dot"></span>GCP 节点控制台</div>
    <div class="meta">
      <span class="chip" id="auth-chip">${esc(authLabel)}</span>
      <span class="chip" id="month">${esc(state.month)}</span>
      <button id="refresh">刷新</button>
    </div>
  </header>

  <div class="banner" id="banner" hidden></div>

  <section class="hero">
    <div>
      <div class="label">本月已用 · ${state.nodes.length} 地合计（每区 ${perQuotaGb.toFixed(0)} GB）</div>
      <div class="big"><span id="used">${usedGb.toFixed(2)}</span><span class="unit">GB</span></div>
      <div class="subline">剩余 <b id="left">${leftGb.toFixed(1)}</b> GB　/　总配额 <b id="quota">${totalQuotaGb.toFixed(0)}</b> GB（${state.nodes.length} × ${perQuotaGb.toFixed(0)}）</div>
      <div class="bar"><div class="fill" id="fill" style="width:${pct.toFixed(2)}%"></div></div>
      <div class="pct" id="pct">${pct.toFixed(1)}% · 超出后 Standard 层级按 $0.11/GB 计费</div>
    </div>
    <div class="side">
      <div class="kv"><span>计费周期</span><b>${fmtDate(now)} → ${fmtDate(end)}</b></div>
      <div class="kv"><span>运行中</span><b id="online">-</b></div>
      <div class="kv"><span>数据更新</span><b id="updated">-</b></div>
      <button class="kill" id="kill">全部关机</button>
    </div>
  </section>

  <section class="grid" id="grid">
    ${state.nodes.map((n) => card(n, n.quota || quota)).join("\n")}
  </section>

  <section class="subbox">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px">
      <h2 style="margin-bottom:0">订阅地址</h2>
      <span class="pill ${subMeta.issued ? "ok" : "wait"}" id="sub-status"><i></i><span>${subMeta.issued ? (subMeta.persisted ? "已加密入库" : "待迁入加密库") : "未签发"}</span></span>
    </div>
    <div class="subrow">
      <input id="suburl" readonly value="" placeholder="${esc(subPlaceholder)}">
      <button class="btn primary ghost" id="fetchsub">${subMeta.issued ? "获取订阅链接" : "首次签发并获取"}</button>
      <button class="btn ghost" id="copysub" disabled>复制</button>
      <button class="btn ghost" id="copyclash" disabled>复制 Clash</button>
      <a id="import" href="#" aria-disabled="true" style="opacity:.5">导入 Shadowrocket</a>
      <button class="btn ghost" id="resetsub" style="color:#fb7185;border-color:rgba(251,113,133,.3)">轮换订阅</button>
    </div>
    <p class="tip">
      订阅 Token 采用<b>首次获取时签发</b>并用 Worker Secret <code>MASTER_KEY</code>（AES-256-GCM）加密存储于 KV <code>sec:sub:v1</code>，不随页面 HTML 明文下发。
      点击右侧<b>「轮换订阅」</b>会统一执行：签发新订阅链接（旧链接立即作废）+ 全部节点排入新 UUID / short_id / REALITY 密钥 + 自动重启当前运行中的节点触发密钥立即更新。
    </p>
    <p class="tip">
      订阅固定包含 ${state.nodes.length * 2} 个入口：每个地区各有「固定名」和「剩余流量名」两条，指向同一台机器。切地区只需要在面板点一下，
      客户端里已经有的节点直接选中即可，<b>不用重新导入订阅</b>；新机器起来后才关旧机器，切换期间不断线。
    </p>
    <p class="tip">
      Clash / Stash 在地址末尾加 <code>?target=clash</code>。流量每 5 分钟由节点上报，统计网卡出向字节（含少量系统更新）。
      免费额度按<b>每个地区各 ${(quota / 1024 ** 3).toFixed(0)} GB</b> 计量（合计 ${(totalQuota / 1024 ** 3).toFixed(0)} GB），
      每条「剩余流量」显示的是该地区自己的余量。
    </p>
    <p class="tip">
      注：GCP 官方定价页把 Standard 层级这项写成「账号级合计」，这里是按地区分开计量。若实际按合计结算，超出部分约 $0.11/GB，前期量小可以忽略。
    </p>
  </section>

  <section class="subbox" style="margin-top:16px">
    <h2>密钥库状态</h2>
    <div class="banner err" id="sec-broken"${sec.broken ? "" : " hidden"}>${esc(sec.broken)}</div>
    <div class="chips" id="sec-chips">
      ${chip("enc", Boolean(sec.encrypted), sec.encrypted ? "加密密钥库已启用" : "密钥库未启用")}
      ${chip("mk", Boolean(sec.masterKey), sec.masterKey ? "主密钥已配置" : "缺少 MASTER_KEY")}
      ${chip("sub", Boolean(subMeta.persisted), subMeta.persisted ? "订阅 Token 已加密入库" : subMeta.issued ? "订阅 Token 待迁入库" : "订阅 Token 未签发")}
      ${chip("gcp", Boolean(sec.gcpFromStore), sec.gcpFromStore ? "GCP 服务账号在库里" : "GCP 服务账号未入库")}
      ${chip("duck", Boolean(sec.duck), sec.duck ? "DuckDNS 由面板维护" : "DuckDNS 未接管")}
    </div>
    <div class="genrow" id="genrow">${genCells}</div>
    <div class="acts" style="margin-top:12px">
      <button class="btn ghost" id="syncdns">立即同步 DuckDNS</button>
    </div>
    <p class="tip">
      节点凭据（UUID、short_id、Reality 公钥）与订阅 Token 均以 AES-256-GCM 加密存在 KV 里，主密钥只在 Worker secret 中。
      Reality <b>私钥只存在于节点本地</b>，面板拿不到。所有密钥统一由上方<b>「轮换订阅」</b>触发更新：当前运行中的节点会自动重启并立即重生密钥对回报公钥，冷备节点将在下次开机时自动应用新密钥。
    </p>
    <details class="adv">
      <summary>写入 GCP 服务账号 / DuckDNS token（加密存进 KV，不再用 Worker secret）</summary>
      <div class="subrow" style="margin-top:12px">
        <input id="ducktok" placeholder="DuckDNS token（形如 6597d3a0-…）">
        <button class="btn ghost" id="saveduck">保存</button>
      </div>
      <div class="subrow" style="margin-top:8px">
        <textarea id="sajson" rows="4" placeholder='粘贴 GCP 服务账号 JSON（含 client_email 与 private_key）'></textarea>
        <button class="btn ghost" id="savegcp">保存</button>
      </div>
      <p class="tip">服务账号只需要自定义角色里的 <code>compute.instances.get / start / stop / reset</code> 与 <code>compute.zoneOperations.get</code> 权限。</p>
    </details>
  </section>
</div>
<div id="toast"></div>

<script>
var S = ${safeJson(state)};
var SUB = '';
var CLASH_SUB = '';

function fmt(bytes){
  if(!bytes) return '0 MB';
  var gb = bytes/1073741824;
  if(gb >= 1) return gb.toFixed(gb >= 10 ? 1 : 2) + ' GB';
  return (bytes/1048576).toFixed(0) + ' MB';
}
function statusInfo(s){
  switch(s){
    case 'RUNNING': return ['ok','运行中'];
    case 'TERMINATED': return ['','已关机'];
    case 'STOPPING': return ['wait','关机中'];
    case 'PROVISIONING': case 'STAGING': case 'REPAIRING': return ['wait','启动中'];
    case 'MISSING': return ['bad','实例不存在'];
    case 'ERROR': return ['bad','读取失败'];
    default: return ['wait','状态未知'];
  }
}
function toast(msg){
  var t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(function(){ t.classList.remove('show'); }, 2400);
}
function level(p){ return p >= 90 ? 'danger' : (p >= 70 ? 'warn' : ''); }
function setChip(id, ok, text){
  var el = document.querySelector('#sec-chips [data-chip="'+id+'"]');
  if(!el) return;
  el.className = 'pill ' + (ok ? 'ok' : 'bad');
  var sp = el.querySelector('span');
  if(sp) sp.textContent = text;
}
function b64Utf8(str){
  var bytes = new TextEncoder().encode(str);
  var bin = '';
  for(var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function applySubUrl(url, clashUrl){
  SUB = url || '';
  CLASH_SUB = clashUrl || (SUB ? (SUB + '?target=clash') : '');
  var inp = document.getElementById('suburl');
  if(inp) inp.value = SUB;
  var c1 = document.getElementById('copysub');
  var c2 = document.getElementById('copyclash');
  var imp = document.getElementById('import');
  if(c1) c1.disabled = !SUB;
  if(c2) c2.disabled = !CLASH_SUB;
  if(imp){
    imp.setAttribute('aria-disabled', SUB ? 'false' : 'true');
    imp.style.opacity = SUB ? '1' : '.5';
  }
}

function render(s){
  S = s;
  var q = s.quota || 1;
  var qt = s.quotaTotal || q * ((s.nodes && s.nodes.length) || 1);
  var pct = Math.min(100, s.total/qt*100);
  document.getElementById('used').textContent = (s.total/1073741824).toFixed(2);
  document.getElementById('left').textContent = (Math.max(0,qt-s.total)/1073741824).toFixed(1);
  var qEl = document.getElementById('quota');
  if(qEl) qEl.textContent = (qt/1073741824).toFixed(0);
  var fill = document.getElementById('fill');
  fill.style.width = pct.toFixed(2) + '%';
  fill.className = 'fill ' + level(pct);
  document.getElementById('pct').textContent = pct.toFixed(1) + '% · 超出后 Standard 层级按 $0.11/GB 计费';
  document.getElementById('month').textContent = s.month;

  var online = 0, lastTs = 0;
  s.nodes.forEach(function(n){
    var el = document.querySelector('.node[data-id="'+n.id+'"]');
    if(!el) return;
    if(n.status === 'RUNNING') online++;
    if(n.reportedAt > lastTs) lastTs = n.reportedAt;

    var si = statusInfo(n.status);
    var pill = el.querySelector('[data-role="pill"]');
    pill.className = 'pill ' + si[0];
    pill.title = n.error || '';
    el.querySelector('[data-role="statustext"]').textContent = si[1];
    el.classList.toggle('on', n.status === 'RUNNING');

    var nq = n.quota || q;
    el.querySelector('[data-role="bytes"]').textContent = fmt(n.bytes);
    var bp = Math.min(100, n.bytes/nq*100);
    el.querySelector('[data-role="share"]').textContent = bp.toFixed(2) + '%';
    var leftEl = el.querySelector('[data-role="nleft"]');
    if(leftEl){
      var lg = Math.floor(Math.max(0, nq - n.bytes)/1073741824*10)/10;
      leftEl.textContent = (Number.isInteger(lg) ? lg : lg.toFixed(1)) + ' GB';
    }
    var bar = el.querySelector('[data-role="bar"]');
    bar.style.width = bp.toFixed(2) + '%';
    bar.className = level(bp);

    var copyBtn = el.querySelector('[data-role="copy"]');
    if(copyBtn){
      copyBtn.setAttribute('data-link', n.link || '');
      copyBtn.disabled = !n.link;
    }

    var btn = el.querySelector('[data-role="power"]');
    var sw = s.switching && s.switching.node === n.id;
    if(n.status === 'RUNNING'){ btn.textContent = '当前节点'; btn.disabled = true; }
    else if(sw || n.status === 'PROVISIONING' || n.status === 'STAGING' || n.status === 'STOPPING'){
      btn.textContent = '切换中…'; btn.disabled = true;
    }
    else { btn.textContent = '切换到这里'; btn.disabled = false; }
  });

  // 同步更新密钥库状态、异常告警、订阅签发状态和各节点凭据代次
  var sec = s.secrets || {};
  var subMeta = sec.sub || {};
  var brokenEl = document.getElementById('sec-broken');
  if(brokenEl){
    brokenEl.textContent = sec.broken || '';
    brokenEl.hidden = !sec.broken;
  }
  setChip('enc', Boolean(sec.encrypted), sec.encrypted ? '加密密钥库已启用' : '密钥库未启用');
  setChip('mk', Boolean(sec.masterKey), sec.masterKey ? '主密钥已配置' : '缺少 MASTER_KEY');
  setChip('sub', Boolean(subMeta.persisted), subMeta.persisted ? '订阅 Token 已加密入库' : (subMeta.issued ? '订阅 Token 待迁入库' : '订阅 Token 未签发'));
  setChip('gcp', Boolean(sec.gcpFromStore), sec.gcpFromStore ? 'GCP 服务账号在库里' : 'GCP 服务账号未入库');
  setChip('duck', Boolean(sec.duck), sec.duck ? 'DuckDNS 由面板维护' : 'DuckDNS 未接管');

  var subSt = document.getElementById('sub-status');
  if(subSt){
    subSt.className = 'pill ' + (subMeta.issued ? 'ok' : 'wait');
    var ssp = subSt.querySelector('span');
    if(ssp) ssp.textContent = subMeta.issued ? (subMeta.persisted ? '已加密入库' : '待迁入加密库') : '未签发';
  }
  var fbtn = document.getElementById('fetchsub');
  if(fbtn) fbtn.textContent = subMeta.issued ? '获取订阅链接' : '首次签发并获取';
  var sinp = document.getElementById('suburl');
  if(sinp && !SUB){
    sinp.placeholder = subMeta.issued
      ? '已使用 MASTER_KEY 加密存库，点击「获取订阅链接」解密显示'
      : '尚未签发订阅 Token，点击「首次签发并获取」生成并加密存库';
  }

  s.nodes.forEach(function(n){
    var cell = document.querySelector('#genrow [data-gen-id="'+n.id+'"] .v');
    if(!cell) return;
    var sn = (sec.nodes || {})[n.id] || {};
    cell.textContent = 'gen ' + (sn.gen || '-');
    if(sn.pendingGen){
      var em = document.createElement('em');
      em.textContent = '→ ' + sn.pendingGen + ' 待生效';
      cell.appendChild(em);
    } else if(!sn.hasKey){
      var em2 = document.createElement('em');
      em2.textContent = '待节点回报公钥';
      cell.appendChild(em2);
    }
  });

  document.getElementById('online').textContent = online + ' / ' + s.nodes.length;
  document.getElementById('updated').textContent = lastTs ? ago(lastTs) : '等待上报';

  var banner = document.getElementById('banner');
  function findNode(id){
    for(var i=0;i<s.nodes.length;i++){ if(s.nodes[i].id === id) return s.nodes[i]; }
    return null;
  }
  if(s.switching){
    var t = findNode(s.switching.node);
    var elapsedSec = Math.max(0, Math.floor((Date.now() - (s.switching.since || Date.now())) / 1000));
    var txt = (t && t.status === 'RUNNING')
      ? ('新节点已启动，等待就绪回报后关闭旧节点（已等待 ' + elapsedSec + 's）')
      : ('新节点启动中（已等待 ' + elapsedSec + 's），旧节点继续服务，不断线');
    banner.className = 'banner';
    banner.hidden = false;
    banner.textContent = '';
    var sp = document.createElement('span');
    sp.className = 'spin';
    var msg = document.createElement('span');
    msg.className = 'bmsg';
    var b = document.createElement('b');
    b.textContent = '正在切换到 ' + (t ? t.name : s.switching.node);
    msg.appendChild(b);
    msg.appendChild(document.createTextNode(' ' + txt));
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'bact';
    cancelBtn.textContent = '取消切换';
    cancelBtn.addEventListener('click', function(){ cancelSwitch('cancel'); });
    banner.appendChild(sp);
    banner.appendChild(msg);
    banner.appendChild(cancelBtn);
  } else if(s.switchError){
    var ft = findNode(s.switchError.node);
    banner.className = 'banner err';
    banner.hidden = false;
    banner.textContent = '';
    var emsg = document.createElement('span');
    emsg.className = 'bmsg';
    var eb = document.createElement('b');
    eb.textContent = '切换到 ' + (ft ? ft.name : s.switchError.node) + ' 失败：';
    emsg.appendChild(eb);
    emsg.appendChild(document.createTextNode(s.switchError.message || s.switchError.code || '未知错误'));
    var closeBtn = document.createElement('button');
    closeBtn.className = 'bact';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', function(){ cancelSwitch('dismiss'); });
    banner.appendChild(emsg);
    banner.appendChild(closeBtn);
  } else {
    banner.className = 'banner';
    banner.hidden = true;
  }
}
function isTransitioning(s){
  if(!s) return false;
  if(s.switching) return true;
  return (s.nodes || []).some(function(n){
    return n.status === 'PROVISIONING' || n.status === 'STAGING' || n.status === 'STOPPING';
  });
}
function ago(ts){
  var m = Math.round((Date.now() - ts)/60000);
  if(m < 1) return '刚刚';
  if(m < 60) return m + ' 分钟前';
  return Math.round(m/60) + ' 小时前';
}

var fast = null;
function pollFast(){
  if(fast) clearInterval(fast);
  var n = 0;
  fast = setInterval(async function(){
    n++;
    try {
      var r = await fetch('/admin/api/state', {cache:'no-store'});
      if(r.ok){
        var d = await r.json();
        render(d);
        if(!isTransitioning(d)){ clearInterval(fast); fast = null; return; }
      }
    } catch(e){}
    if(n >= 120) { clearInterval(fast); fast = null; }
  }, 3000);
}

async function cancelSwitch(action){
  try {
    var r = await fetch('/admin/api/power', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({action: action || 'cancel'})
    });
    var d = await r.json();
    if(!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    render(d);
    if(action === 'cancel') toast('已取消切换');
  } catch(e){
    toast('操作失败：' + e.message);
  }
}

async function refresh(force){
  try {
    var r = await fetch('/admin/api/state' + (force ? '?force=1' : ''), {cache:'no-store'});
    if(!r.ok) throw new Error('HTTP ' + r.status);
    render(await r.json());
  } catch(e){ toast('刷新失败：' + e.message); }
}

async function power(id){
  var btn = document.querySelector('.node[data-id="'+id+'"] [data-role="power"]');
  if(btn){ btn.disabled = true; btn.textContent = '下发中…'; }
  try {
    var r = await fetch('/admin/api/power', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({node:id})
    });
    var d = await r.json();
    if(!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    render(d);
    toast(id === 'off' ? '已关闭全部节点' : '已下发切换：新节点就绪后自动关闭旧节点');
    pollFast();
  } catch(e){
    toast('操作失败：' + e.message);
    refresh(true);
  }
}

async function fetchSubToken(rotate){
  if(rotate && !confirm('轮换订阅？\\n\\n将同时执行：\\n1. 签发新订阅链接并立即作废旧链接\\n2. 全部节点排入新 UUID / short_id / REALITY 密钥\\n3. 自动重启当前运行中的节点以立即触发密钥更新\\n\\n完成后请重新导入新订阅地址。')) return;
  var btn = document.getElementById(rotate ? 'resetsub' : 'fetchsub');
  if(btn) btn.disabled = true;
  try {
    var r = await fetch('/admin/api/sub-token', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({rotate: Boolean(rotate)})
    });
    var d = await r.json();
    if(!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    applySubUrl(d.url, d.clashUrl);
    if(rotate){
      var rst = (d.restarted && d.restarted.length) ? ('，已重启节点：' + d.restarted.join('、')) : '';
      var warn = (d.restartErrors && d.restartErrors.length) ? ('（重启告警：' + d.restartErrors[0] + '）') : '';
      toast('订阅与全部节点密钥已轮换' + rst + warn);
      refresh(true);
      pollFast();
    } else if(d.created) {
      toast('首次签发完成，订阅 Token 已 AES-GCM 加密存库');
      refresh(false);
    } else if(d.migrated) {
      toast('已将旧订阅 Token 加密迁入 KV');
      refresh(false);
    } else {
      toast('已解密获取订阅地址');
      refresh(false);
    }
  } catch(e){
    toast((rotate ? '轮换订阅失败：' : '获取订阅 Token 失败：') + e.message);
  } finally {
    if(btn) btn.disabled = false;
  }
}

function copy(text, label){
  if(!text){ toast('暂无可复制内容'); return; }
  var done = function(){ toast((label || '已复制') ); };
  if(navigator.clipboard && window.isSecureContext){
    navigator.clipboard.writeText(text).then(done, function(){ fallback(); });
  } else { fallback(); }
  function fallback(){
    var ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch(e){ toast('复制失败，请手动选择'); }
    document.body.removeChild(ta);
  }
}

document.querySelectorAll('[data-role="power"]').forEach(function(b){
  b.addEventListener('click', function(){ power(b.getAttribute('data-node')); });
});
document.querySelectorAll('[data-role="copy"]').forEach(function(b){
  b.addEventListener('click', function(){ copy(b.getAttribute('data-link'), '节点链接已复制'); });
});
document.getElementById('fetchsub').addEventListener('click', function(){ fetchSubToken(false); });
document.getElementById('resetsub').addEventListener('click', function(){ fetchSubToken(true); });
document.getElementById('copysub').addEventListener('click', function(){ copy(SUB, '订阅地址已复制'); });
document.getElementById('copyclash').addEventListener('click', function(){ copy(CLASH_SUB, 'Clash 订阅地址已复制'); });
document.getElementById('refresh').addEventListener('click', function(){ refresh(true); });
document.getElementById('kill').addEventListener('click', function(){
  if(confirm('关闭全部节点？')) power('off');
});
document.getElementById('import').addEventListener('click', function(e){
  e.preventDefault();
  if(!SUB){ toast('请先点击「获取订阅链接」'); return; }
  var b64 = b64Utf8(SUB);
  location.href = 'shadowrocket://add/sub://' + b64 + '?remark=GCP-Proxy';
});

document.getElementById('syncdns').addEventListener('click', async function(){
  var btn = document.getElementById('syncdns');
  btn.disabled = true;
  try {
    var r = await fetch('/admin/api/dns', {method:'POST'});
    var d = await r.json();
    if(!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    if(!d.hasToken) toast('尚未配置 DuckDNS token');
    else toast('DuckDNS 已同步：' + (d.synced && d.synced.length ? d.synced.map(function(x){ return x.node + '=' + x.ip; }).join('、') : '无需更新'));
  } catch(e){ toast('同步失败：' + e.message); }
  finally { btn.disabled = false; }
});
document.getElementById('saveduck').addEventListener('click', async function(){
  var t = document.getElementById('ducktok').value.trim();
  if(!t){ toast('先填 token'); return; }
  var r = await fetch('/admin/api/secret', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'duck',token:t})});
  var d = await r.json();
  toast(r.ok ? 'DuckDNS token 已加密保存' : ('保存失败：' + (d.error || r.status)));
  if(r.ok) refresh(true);
});
document.getElementById('savegcp').addEventListener('click', async function(){
  var k = document.getElementById('sajson').value.trim();
  if(!k){ toast('先粘贴服务账号 JSON'); return; }
  var r = await fetch('/admin/api/secret', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'gcp',key:k})});
  var d = await r.json();
  toast(r.ok ? ('服务账号已保存：' + d.gcp) : ('保存失败：' + (d.error || r.status)));
  if(r.ok) refresh(true);
});

render(S);
if(isTransitioning(S)) pollFast();
setInterval(function(){ refresh(false); }, 15000);
</script>
</body>
</html>`;
}

export function renderLogin(wrong) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>需要访问口令</title>
<style>${STYLE}
  .login{max-width:360px;margin:16vh auto 0;border:1px solid var(--line);border-radius:18px;padding:26px;background:var(--panel)}
  .login h1{font-size:16px;font-weight:600;margin-bottom:6px}
  .login p{font-size:13px;color:var(--muted);margin-bottom:18px}
  .login input{width:100%;background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:10px;padding:11px 12px;color:var(--text);font-size:14px;margin-bottom:12px}
  .login button{width:100%;border:1px solid rgba(52,211,153,.35);background:linear-gradient(135deg,rgba(34,211,238,.18),rgba(52,211,153,.18));color:#a7f3d0;border-radius:10px;padding:11px;font-size:14px;cursor:pointer}
  .err{color:#fb7185;font-size:12.5px;margin-bottom:12px}
</style>
</head>
<body>
<form class="login" method="GET" action="/admin/">
  <h1>GCP 节点控制台</h1>
  <p>请输入访问口令</p>
  ${wrong ? '<div class="err">口令不正确</div>' : ""}
  <input name="k" type="password" autofocus autocomplete="current-password" placeholder="访问口令">
  <button type="submit">进入</button>
</form>
</body>
</html>`;
}

export function renderAccessDenied(reason) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Cloudflare Zero Trust 认证受限</title>
<style>${STYLE}
  .login{max-width:440px;margin:16vh auto 0;border:1px solid var(--line);border-radius:18px;padding:26px;background:var(--panel)}
  .login h1{font-size:16px;font-weight:600;margin-bottom:8px}
  .login p{font-size:13px;color:var(--muted);line-height:1.7;margin-bottom:12px}
  .err{color:#fda4af;font-size:12.5px;padding:10px 12px;border-radius:10px;border:1px solid rgba(251,113,133,.32);background:rgba(251,113,133,.10);word-break:break-word}
</style>
</head>
<body>
<div class="login">
  <h1>需要 Cloudflare Zero Trust 登录</h1>
  <p>本控制台已启用 Cloudflare Access 零信任认证，请通过受保护的面板域名访问 <code>/admin/</code> 完成身份验证，不要直接访问未受保护的 <code>workers.dev</code> 入口。</p>
  <div class="err">${esc(reason || "未提供有效的 Cloudflare Access JWT")}</div>
</div>
</body>
</html>`;
}
