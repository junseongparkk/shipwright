#!/usr/bin/env node
/**
 * Render the recorded MCP session into a page that can be read and captured.
 *
 * The page is not a mock-up: it is built from session/mcp-session.ndjson, the
 * bytes that crossed the pipe between the client and the server. Requests,
 * responses, timings, payload sizes and the tool schemas all come from that
 * file, so what a judge sees on the page is what the server actually answered.
 *
 *   node tools/render-mcp-trace.mjs --session session/mcp-session.ndjson \
 *                                   --out preview/mcp-live.html
 *
 * `?step=N` reveals the session up to exchange N (used for the demo capture);
 * with no parameter the whole session is shown.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const defaultSession = path.join(root, 'session', 'mcp-session.ndjson');
const sessionPath = path.resolve(arg('session', defaultSession));
const outPath = path.resolve(arg('out', path.join(root, 'preview', 'mcp-live.html')));

const lines = (await readFile(sessionPath, 'utf8')).trim().split('\n');
const events = lines.map((line) => JSON.parse(line));

const pairs = [];
let pendingRequest = null;
for (const event of events) {
  if (event.direction === 'client->server') {
    if (event.id === null || event.id === undefined) {
      pairs.push({ request: event, response: null });
    } else {
      pendingRequest = event;
    }
  } else if (pendingRequest && event.id === pendingRequest.id) {
    pairs.push({ request: pendingRequest, response: event });
    pendingRequest = null;
  }
}

const totalMs = events.reduce((max, e) => Math.max(max, e.t_ms || 0), 0);
const bytes = events.reduce((sum, e) => sum + (e.bytes || 0), 0);

const data = {
  recordedAt: events[0]?.at || null,
  transport: 'stdio · newline-delimited JSON-RPC 2.0',
  durationMs: totalMs,
  bytes,
  exchanges: events.length,
  pairs,
};

const html = page(data);
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, html, 'utf8');
console.log(`trace: ${pairs.length} exchanges → ${outPath}`);

function page(payload) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Shipwright · Atlassian MCP session</title>
<style>
  :root{--ink:#172b4d;--mut:#626f86;--line:#dfe1e6;--bg:#f4f5f7;--blue:#0c66e4;--green:#216e4e;--amber:#a54800;--red:#ae2a19;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
  .shell{display:grid;grid-template-columns:320px 1fr;min-height:100vh}
  aside{background:#fff;border-right:1px solid var(--line);padding:26px 24px;position:sticky;top:0;height:100vh;overflow:auto}
  .logo{display:flex;align-items:center;gap:10px;margin-bottom:22px}
  .logo svg{width:26px;height:26px;color:var(--blue)}
  .logo b{font-size:16px;letter-spacing:-.2px}
  .kicker{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--mut);margin:22px 0 8px;font-weight:600}
  .meta{font-size:12.5px;line-height:1.75;color:#44546f}
  .meta code{font-family:var(--mono);font-size:11.5px;background:#f1f2f4;padding:1px 5px;border-radius:4px;word-break:break-all}
  .badge{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;border-radius:999px;padding:3px 9px;background:#e9f2ff;color:var(--blue)}
  .dot{width:6px;height:6px;border-radius:50%;background:currentColor}
  main{padding:26px 34px 60px;max-width:1120px}
  h1{font-size:19px;margin:0 0 4px;letter-spacing:-.3px}
  .sub{color:var(--mut);font-size:12.5px;margin:0 0 22px}
  .x{border:1px solid var(--line);background:#fff;border-radius:12px;margin-bottom:16px;overflow:hidden;box-shadow:0 1px 1px rgba(9,30,66,.06)}
  .x.hot{border-color:#85b8ff;box-shadow:0 0 0 3px rgba(12,102,228,.12)}
  .x-head{display:flex;align-items:center;gap:10px;padding:11px 16px;border-bottom:1px solid #ebecf0;font-size:12.5px}
  .x-head .n{font-family:var(--mono);color:var(--mut);font-size:11px}
  .x-head .m{font-family:var(--mono);font-weight:600}
  .x-head .t{margin-left:auto;color:var(--mut);font-size:11.5px;font-family:var(--mono)}
  .pill{font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;padding:2px 7px;border-radius:4px;background:#dcfff1;color:var(--green)}
  .pill.err{background:#ffeceb;color:var(--red)}
  .body{padding:14px 16px}
  .row{display:flex;gap:10px;align-items:baseline;margin:0 0 10px}
  .row:last-child{margin-bottom:0}
  .lab{width:64px;flex:none;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--mut);font-weight:600}
  .args{display:flex;flex-wrap:wrap;gap:6px}
  .arg{font-family:var(--mono);font-size:11.5px;background:#f1f2f4;border:1px solid #e4e6ea;border-radius:6px;padding:3px 8px}
  .arg b{color:var(--blue);font-weight:600}
  .verdict{display:flex;align-items:center;gap:12px;margin-bottom:12px}
  .score{font-size:34px;font-weight:700;letter-spacing:-1.2px;line-height:1}
  .score span{font-size:14px;color:var(--mut);font-weight:500;letter-spacing:0}
  .vlabel{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:4px 10px;border-radius:6px;background:#ffeceb;color:var(--red)}
  .vlabel.almost{background:#fff7d6;color:var(--amber)}
  .vlabel.ready{background:#dcfff1;color:var(--green)}
  .headline{font-size:13px;color:#44546f;margin:0 0 12px}
  table{border-collapse:collapse;width:100%;font-size:12px}
  td{padding:5px 8px;border-bottom:1px solid #f1f2f4;vertical-align:top}
  tr:last-child td{border-bottom:none}
  td.st{width:76px;font-weight:600}
  td.st.fail{color:var(--red)}td.st.warn{color:var(--amber)}td.st.pass{color:var(--green)}td.st.skipped{color:var(--mut)}
  td.id{width:120px;font-family:var(--mono);color:var(--mut)}
  .hash{font-family:var(--mono);font-size:11.5px;background:#f7f8f9;border:1px dashed var(--line);border-radius:6px;padding:8px 10px;word-break:break-all;color:#44546f}
  .hash b{color:var(--ink)}
  .meta-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
  .chip{font-size:11px;color:#44546f;background:#f7f8f9;border:1px solid var(--line);border-radius:999px;padding:2px 9px;font-family:var(--mono)}
  .tools{display:grid;gap:8px}
  .tool{border:1px solid var(--line);border-radius:8px;padding:9px 11px;background:#fbfcfe}
  .tool b{font-family:var(--mono);font-size:12px}
  .tool p{margin:3px 0 6px;font-size:11.5px;color:var(--mut);line-height:1.45}
  .req{font-size:11px;color:var(--mut);font-family:var(--mono);margin-top:6px}
  .foot{margin-top:26px;font-size:11.5px;color:var(--mut);line-height:1.6;border-top:1px solid var(--line);padding-top:14px}
</style></head>
<body><div class="shell">
<aside>
  <div class="logo">
    <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 22.5h22l-3.2 4.1a3 3 0 0 1-2.4 1.2H10.6a3 3 0 0 1-2.4-1.2L5 22.5Z" fill="currentColor" opacity=".9"/><path d="M16 4.2 18 9l5 .6-3.7 3.4 1 4.9-4.3-2.4-4.3 2.4 1-4.9L9 9.6 14 9l2-4.8Z" fill="currentColor" opacity=".35"/></svg>
    <b>Shipwright</b>
  </div>
  <span class="badge"><span class="dot"></span>Rovo MCP · preview</span>
  <div class="kicker">Session</div>
  <div class="meta">
    Transport <code>${payload.transport}</code><br>
    Server <code>shipwright 2.2.1</code><br>
    Module <code>rovo:mcp</code><br>
    Exchanges <b>${payload.exchanges}</b><br>
    Wire bytes <b>${(payload.bytes / 1024).toFixed(1)} KB</b><br>
    Session <b>${payload.durationMs} ms</b>
  </div>
  <div class="kicker">Endpoint for third-party clients</div>
  <div class="meta"><code>https://mcp.atlassian.com/forge/&lt;appId&gt;</code></div>
  <div class="kicker">Scopes</div>
  <div class="meta"><code>read:jira-work</code></div>
  <div class="kicker">Captured</div>
  <div class="meta">${(payload.recordedAt || '').replace('T', ' ').slice(0, 19)} UTC</div>
</aside>
<main>
  <h1>An agent asks a Jira release whether it can ship</h1>
  <p class="sub">Every card below is one exchange on the wire, recorded from a real stdio session between an MCP client and Shipwright&rsquo;s server.</p>
  <div id="trace"></div>
  <div class="foot">
    Recorded with <code>tools/mcp-client.mjs</code> against <code>tools/mcp-server.mjs</code>; the server runs the app&rsquo;s own tool code over a recorded Jira response set.
    Nothing here is hand-written output, and nothing was sent anywhere.
  </div>
</main></div>
<script id="session" type="application/json">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>
<script>
const S = JSON.parse(document.getElementById('session').textContent);
const stepParam = new URLSearchParams(location.search).get('step');
const maxStep = stepParam ? Number(stepParam) : S.pairs.length;
const box = document.getElementById('trace');

function el(tag, cls, html){ const n = document.createElement(tag); if(cls) n.className = cls; if(html !== undefined) n.innerHTML = html; return n; }
function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function label(p){
  const m = p.request?.message;
  if(!m) return 'exchange';
  if(m.method === 'tools/call') return 'tools/call · ' + m.params.name;
  if(m.method === 'notifications/initialized') return 'notifications/initialized';
  return m.method || 'exchange';
}

function render(){
  box.innerHTML = '';
  S.pairs.slice(0, maxStep).forEach((p, i) => {
    const res = p.response?.message?.result;
    const err = p.response?.message?.error;
    const card = el('div', 'x' + (i === maxStep - 1 ? ' hot' : ''));
    const isErr = Boolean(err) || (res && res.isError);
    const elapsed = p.response ? (p.response.t_ms - (p.request.t_ms || 0)) : null;
    const head = el('div', 'x-head',
      '<span class="n">#' + String(i + 1).padStart(2, '0') + '</span>' +
      '<span class="m">' + esc(label(p)) + '</span>' +
      '<span class="pill' + (isErr ? ' err' : '') + '">' + (p.response ? (isErr ? 'error' : 'ok') : 'sent') + '</span>' +
      '<span class="t">' + (elapsed === null ? 'notification' : elapsed + ' ms') + ' · ' + (p.response?.bytes ?? 0) + ' B on the wire</span>');
    card.appendChild(head);
    const body = el('div', 'body');

    if (p.request?.message?.params?.arguments) {
      const args = p.request.message.params.arguments;
      const chips = Object.entries(args).map(([k, v]) => '<span class="arg"><b>' + esc(k) + '</b> ' + esc(JSON.stringify(v)) + '</span>').join('');
      body.appendChild(el('div', 'row', '<span class="lab">Args</span><span class="args">' + chips + '</span>'));
    }

    if (res?.tools) {
      const wrap = el('div', 'tools');
      res.tools.forEach(t => {
        const props = Object.entries(t.inputSchema.properties || {}).map(([k, v]) => k + (t.inputSchema.required?.includes(k) ? '*' : '')).join(' · ');
        wrap.appendChild(el('div', 'tool', '<b>' + esc(t.name) + '</b><p>' + esc(t.description) + '</p><div class="req">' + esc(props) + '</div>'));
      });
      body.appendChild(el('div', 'row', '<span class="lab">Tools</span>'));
      body.appendChild(wrap);
    } else if (res?.structuredContent) {
      body.appendChild(structured(res.structuredContent, res._meta));
    } else if (res?.protocolVersion) {
      body.appendChild(el('div', 'row', '<span class="lab">Agreed</span><span class="args"><span class="arg"><b>protocol</b> ' + esc(res.protocolVersion) + '</span><span class="arg"><b>server</b> ' + esc(res.serverInfo.name) + ' ' + esc(res.serverInfo.version) + '</span></span>'));
    } else if (err) {
      body.appendChild(el('div', 'row', '<span class="lab">Error</span><span class="args"><span class="arg"><b>' + err.code + '</b> ' + esc(err.message) + '</span></span>'));
    } else if (!p.response) {
      body.appendChild(el('div', 'row', '<span class="lab">Note</span><span class="args"><span class="arg">notification · no reply expected</span></span>'));
    }
    card.appendChild(body);
    box.appendChild(card);
  });
}

function structured(s, meta){
  const frag = document.createDocumentFragment();
  if (s.error) {
    frag.appendChild(el('div', 'args', '<span class="arg"><b>' + esc(s.error.code) + '</b> ' + esc(s.error.message) + '</span>'));
    return frag;
  }
  if (s.check) {
    frag.appendChild(el('div', 'headline', '<b>' + esc(s.check.title) + '</b> · ' + esc(s.check.question)));
    frag.appendChild(el('div', 'meta-chips',
      '<span class="chip">weight ' + s.check.weight + '</span>' +
      '<span class="chip">' + (s.check.required ? 'required' : 'scored') + '</span>' +
      '<span class="chip">' + (s.check.heuristic ? 'heuristic' : 'deterministic') + '</span>'));
    frag.appendChild(el('div', '', '<pre>' + esc(s.check.how) + '</pre>'));
    return frag;
  }
  if (s.verdict) {
    const v = el('div', 'verdict');
    v.innerHTML = '<div class="score">' + s.score + '<span>/100</span></div>' +
      '<div class="vlabel ' + (s.verdict === 'READY' ? 'ready' : s.verdict === 'ALMOST READY' ? 'almost' : '') + '">' + esc(s.verdict) + '</div>' +
      '<div style="font-size:12px;color:#626f86">' + (s.partial ? 'partial read · capped' : 'complete read') + '</div>';
    frag.appendChild(v);
    if (s.headline) frag.appendChild(el('div', 'headline', esc(s.headline)));
    if (s.checks) {
      const rows = s.checks.map(c => '<tr><td class="st ' + c.status.toLowerCase() + '">' + esc(c.status) + '</td><td class="id">' + esc(c.id) + '</td><td>' + esc(c.finding) + '</td></tr>').join('');
      frag.appendChild(el('table', '', rows));
    }
    if (s.fixFirst) {
      const rows = s.fixFirst.map(f => '<tr><td class="id">' + esc(f.issue) + '</td><td>' + esc(f.reason) + '</td></tr>').join('');
      frag.appendChild(el('div', 'kicker', 'Fix first'));
      frag.appendChild(el('table', '', rows));
    }
    if (s.blockers) {
      frag.appendChild(el('div', 'kicker', 'Blocking checks'));
      const rows = s.blockers.map(b => '<tr><td class="st ' + b.severity + '">' + esc(b.severity) + '</td><td class="id">' + esc(b.check) + '</td><td>' + esc(b.finding) + ' · ' + esc(b.issues.slice(0,2).map(i => i.key + (i.external ? ' (other project)' : '')).join(', ')) + '</td></tr>').join('');
      frag.appendChild(el('table', '', rows));
    }
    if (s.attestation?.inputHash) {
      frag.appendChild(el('div', 'kicker', 'Attestation'));
      frag.appendChild(el('div', 'hash', '<b>inputHash</b> ' + esc(s.attestation.inputHash) + '<br>engine ' + esc(s.attestation.engine) + ' · issues ' + (s.attestation.issueCount ?? '')));
    }
  }
  if (meta) {
    const chips = ['elapsed ' + meta['shipwright/elapsedMs'] + ' ms', (meta['shipwright/jiraRequests'] || []).length + ' Jira requests', (meta['shipwright/payloadBytes'] || 0) + ' B payload'];
    frag.appendChild(el('div', 'meta-chips', chips.map(c => '<span class="chip">' + esc(c) + '</span>').join('')));
  }
  return frag;
}

render();
</script>
</body></html>`;
}
