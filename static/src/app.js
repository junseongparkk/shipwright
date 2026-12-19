import { invoke as forgeInvoke, getContext as forgeGetContext } from '@forge/bridge';

/* ------------------------------------------------------------------ */
/* Bridge (swappable for local preview)                                */
/* ------------------------------------------------------------------ */

const localBridge = typeof window !== 'undefined' ? window.__SHIPWRIGHT_LOCAL__ : null;

async function invoke(name, payload) {
  if (typeof localBridge === 'function') return localBridge(name, payload);
  return forgeInvoke(name, payload);
}

async function getContext() {
  if (typeof localBridge === 'function') return { siteUrl: '' };
  try {
    return await forgeGetContext();
  } catch {
    return { siteUrl: '' };
  }
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  siteUrl: '',
  projects: [],
  versions: [],
  projectKey: '',
  versionId: '',
  demo: false,
  demoDismissed: false,
  result: null,
  brief: '',
  loading: false,
  booted: false,
  error: null,
  lastRunAt: null,
};

const CHECK_DEFINITIONS = [
  ['blockers', 'Blockers cleared', 'Is anything marked as a release blocker still open?', 25],
  ['dependencies', 'Dependencies unblocked', 'Is any work still waiting on an unresolved issue?', 15],
  ['owners', 'Work has an owner', 'Is in-flight work assigned to a person?', 15],
  ['movement', 'Work is moving', 'Has in-flight work been touched in the last two weeks?', 10],
  ['acceptance', 'Acceptance criteria present', 'Does the work say what “done” means?', 10],
  ['estimates', 'Estimates present', 'Do we know how big the remaining work is?', 10],
  ['scope', 'Scope stayed inside the plan', 'Was work added after the version started?', 10],
  ['duesweep', 'Due dates fit the release', 'Is any work promised for after the release date?', 5],
  ['subtasks', 'Subtasks finished', 'Are any subtasks still open under release work?', 5],
  ['pullrequests', 'Pull requests merged', 'Is code for this release still sitting in review?', 10],
];

const VERDICTS = {
  ready: { label: 'READY', className: 'ready' },
  almost: { label: 'ALMOST READY', className: 'almost' },
  'not-yet': { label: 'NOT YET', className: 'not-yet' },
  blocked: { label: 'BLOCKED', className: 'blocked' },
  empty: { label: 'NO SCOPE', className: 'empty' },
};

const $ = (sel, root = document) => root.querySelector(sel);

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', init);

async function init() {
  $('#run-button').addEventListener('click', () => runCheck());
  $('#project-select').addEventListener('change', onProjectChange);
  $('#version-select').addEventListener('change', onVersionChange);
  $('#demo-toggle').addEventListener('change', onDemoToggle);
  $('#how-button').addEventListener('click', openHow);
  $('#how-close').addEventListener('click', closeHow);
  $('#how-modal').addEventListener('click', (e) => {
    if (e.target === $('#how-modal')) closeHow();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeHow();
  });

  renderHowList();
  renderLoading();
  const ctx = await getContext();
  state.siteUrl = (ctx && ctx.siteUrl) || '';
  if (typeof localBridge === 'function') {
    state.demo = true;
    $('#demo-toggle').checked = true;
    $('#demo-badge').hidden = false;
    applyDemoControls();
    await runCheck();
    return;
  }
  await bootstrap();
}

async function bootstrap() {
  const res = await invoke('bootstrap', {});
  state.booted = true;
  if (!res || res.ok === false) {
    state.error = res?.error?.message || 'Could not read your Jira projects.';
    renderError(state.error, true);
    setStatus('');
    return;
  }
  state.projects = res.projects || [];
  if (!state.projects.length) {
    renderEmpty();
    setStatus('No projects visible to you yet.');
    return;
  }
  const saved = readSaved();
  if (!saved.projectKey && !state.demoDismissed) {
    // First visit: show the labelled sample release so the product is visible
    // before the user has chosen a project. Unticking the switch loads theirs.
    state.demo = true;
    $('#demo-toggle').checked = true;
    $('#demo-badge').hidden = false;
    applyDemoControls();
    await runCheck();
    return;
  }
  const preferred = state.projects.find((p) => p.key === saved.projectKey) || state.projects[0];
  fillProjects(preferred.key);
  await loadVersions(preferred.key, saved.versionId);
}

/* ------------------------------------------------------------------ */
/* Controls                                                             */
/* ------------------------------------------------------------------ */

function fillProjects(selectedKey) {
  const select = $('#project-select');
  select.innerHTML = state.projects
    .map((p) => `<option value="${esc(p.key)}">${esc(p.name)} (${esc(p.key)})</option>`)
    .join('');
  select.value = selectedKey || state.projects[0].key;
  state.projectKey = select.value;
  select.disabled = false;
}

async function onProjectChange() {
  state.projectKey = $('#project-select').value;
  await loadVersions(state.projectKey, '');
}

async function loadVersions(projectKey, preferredVersionId) {
  state.versionId = '';
  const select = $('#version-select');
  select.disabled = true;
  select.innerHTML = '<option value="">Loading versions…</option>';
  const res = await invoke('listVersions', { projectKey });
  state.versions = res?.ok ? res.versions || [] : [];
  select.innerHTML =
    '<option value="">All unresolved work</option>' +
    state.versions
      .map((v) => {
        const date = v.releaseDate ? ` · ${String(v.releaseDate).slice(0, 10)}` : '';
        return `<option value="${esc(v.id)}">${esc(v.name)}${esc(date)}</option>`;
      })
      .join('');
  const wanted = state.versions.find((v) => v.id === preferredVersionId);
  if (wanted) select.value = wanted.id;
  state.versionId = select.value;
  select.disabled = false;
  $('#run-button').disabled = false;
  await runCheck();
}

function onVersionChange() {
  state.versionId = $('#version-select').value;
  runCheck();
}

function onDemoToggle() {
  state.demo = $('#demo-toggle').checked;
  $('#demo-badge').hidden = !state.demo;
  if (state.demo) {
    applyDemoControls();
    runCheck();
    return;
  }
  state.demoDismissed = true;
  if (state.projects.length) {
    bootstrap();
  } else {
    renderEmpty();
  }
}

function applyDemoControls() {
  const project = $('#project-select');
  project.innerHTML = '<option value="PAY">Payments Platform (sample)</option>';
  project.value = 'PAY';
  project.disabled = true;
  const version = $('#version-select');
  version.innerHTML = '<option value="demo">Checkout v3 — 2026.12 (sample)</option>';
  version.value = 'demo';
  version.disabled = true;
  state.projectKey = 'PAY';
  state.versionId = 'demo';
  $('#run-button').disabled = false;
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

async function runCheck() {
  if (state.loading) return;
  state.loading = true;
  state.error = null;
  setStatus('Reading Jira…');
  renderLoading();
  setRunning(true);

  const payload = state.demo
    ? { demo: true }
    : {
        projectKey: state.projectKey,
        version: state.versions.find((v) => v.id === state.versionId) || null,
      };

  const res = await invoke('runCheck', payload);
  state.loading = false;
  setRunning(false);

  if (!res || res.ok === false) {
    state.error = res?.error?.message || 'The check could not finish.';
    renderError(state.error, true);
    setStatus(state.error);
    return;
  }

  state.result = res.result;
  state.brief = res.brief || '';
  state.lastRunAt = res.result.generatedAt;
  renderResults(res.result, res);
  setStatus('');
  saveSelection();
}

function setRunning(running) {
  const btn = $('#run-button');
  btn.disabled = running || (!state.demo && !state.projectKey);
  $('.spinner', btn).hidden = !running;
  $('.label', btn).textContent = running ? 'Checking…' : 'Run check';
}

function setStatus(text, isError = false) {
  const line = $('#status-line');
  line.textContent = text || '';
  line.classList.toggle('is-error', Boolean(isError && text));
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function renderLoading() {
  $('#main').innerHTML = `
    <div class="skeleton" aria-hidden="true">
      <div class="sk-line w40"></div>
      <div class="sk-line w70"></div>
      <div class="sk-line w55"></div>
      <div class="sk-line w70"></div>
      <div class="sk-line w40"></div>
    </div>`;
}

function renderEmpty() {
  $('#main').innerHTML = `
    <div class="state">
      <h2>No Jira projects to read yet</h2>
      <p>Shipwright needs a project with issues and, ideally, a version. You can try the full experience on a sample release without changing anything.</p>
      <button class="btn primary" id="empty-demo" type="button">Load sample workspace</button>
    </div>`;
  $('#empty-demo').addEventListener('click', () => {
    $('#demo-toggle').checked = true;
    onDemoToggle();
  });
}

function renderError(message, retry = false) {
  $('#main').innerHTML = `
    <div class="state">
      <h2>That check did not finish</h2>
      <p>${esc(message)}</p>
      ${retry ? '<button class="btn subtle" id="retry" type="button">Try again</button>' : ''}
    </div>`;
  const retryButton = $('#retry');
  if (retryButton) retryButton.addEventListener('click', runCheck);
}

function renderResults(result, res) {
  if (!result) return;
  const verdict = VERDICTS[result.verdict] || VERDICTS['not-yet'];
  const circumference = 2 * Math.PI * 42;
  const offset = circumference * (1 - Math.max(0, Math.min(100, result.score)) / 100);
  const scopeName = result.version?.name || 'All unresolved work';
  const meta = `${result.project?.name || ''}${result.project?.key ? ` (${result.project.key})` : ''} · ${scopeName}`;
  const skipped = result.checks.filter((c) => c.status === 'skipped').length;

  const counts = `
    <div class="counts">
      <div><b>${result.totals.issues}</b><span>issues</span></div>
      <div><b>${result.totals.inFlight}</b><span>in flight</span></div>
      <div><b>${result.totals.done}</b><span>done</span></div>
    </div>`;

  const fixItems = result.fixFirst.length
    ? `<ol class="fix-list">${result.fixFirst
        .map(
          (f, i) => `<li>
            <span class="fix-rank">${i + 1}</span>
            <div class="fix-body">
              <div class="fix-title"><a href="${issueUrl(f.key)}" target="_blank" rel="noopener">${esc(f.key)} · ${esc(f.summary)}</a></div>
              <div class="fix-reason">${esc(f.reason)}</div>
              <div class="fix-action">${esc(f.action)}</div>
            </div>
          </li>`
        )
        .join('')}</ol>`
    : `<p class="provenance-note">Nothing on the list. The release clears every check.</p>`;

  const dev = result.provenance.devStatus || {};
  const devLabel = dev.available
    ? `<b>${dev.checked}${dev.eligible != null ? ` / ${dev.eligible}` : ''}</b> in-flight issues`
    : '<b>Not connected</b>';
  const points = result.provenance.pointsField;
  const pointsLabel = points ? `<b>${esc(points.name)}</b>${points.exact ? '' : ' (fuzzy match)'}` : '<b>Not found</b>';
  const completeness = result.completeness || { partial: false, reasons: [] };
  const projection = result.projection || [];
  const attestation = result.attestation || null;

  const partialBanner = completeness.partial
    ? `<section class="partial-banner" role="status">
        <b>Partial read</b>
        <span>${esc((completeness.reasons || []).join(' ') || 'Part of the release could not be read.')} The verdict is capped at Almost ready until the whole release can be read.</span>
      </section>`
    : '';

  const projectionPanel = `
      <section class="panel panel--projection">
        <h3>If you fixed one thing</h3>
        ${projection.length
          ? `<ol class="projection-list">${projection
              .map(
                (p) => `<li>
                  <span class="proj-label">${esc(p.label)}</span>
                  <span class="proj-delta">${p.delta > 0 ? '+' : ''}${p.delta}</span>
                  <span class="proj-score">${p.scoreAfter}/100 · ${esc((VERDICTS[p.verdictAfter] || {}).label || p.verdictAfter)}</span>
                </li>`
              )
              .join('')}</ol>
              <p class="provenance-note">Each line re-runs the same engine with only that finding resolved. Nothing is estimated.</p>`
          : '<p class="provenance-note">Every scored check already passes. Nothing left to simulate.</p>'}
      </section>`;

  const html = `
    ${partialBanner}
    <section class="verdict verdict--${verdict.className}" aria-label="Release verdict">
      <div class="score">
        <svg viewBox="0 0 96 96" aria-hidden="true">
          <circle class="track" cx="48" cy="48" r="42"></circle>
          <circle class="value" cx="48" cy="48" r="42"
            stroke-dasharray="${circumference.toFixed(2)}"
            stroke-dashoffset="${offset.toFixed(2)}"></circle>
        </svg>
        <div class="score-num">${result.score}<small>/100</small></div>
      </div>
      <div class="verdict-copy">
        <span class="pill">${esc(verdict.label)}</span>
        <h2>${esc(result.headline)}</h2>
        <p class="verdict-meta">${esc(meta)} · <b>${result.totals.pointsTotal}</b> points · ${result.totals.owners} owners${releaseLine(result.release)}</p>
      </div>
      ${counts}
    </section>

    <div class="panels">
      <section class="panel">
        <h3>Fix first</h3>
        ${fixItems}
      </section>
      <section class="panel">
        <h3>What this check read</h3>
        <ul class="provenance-list">
          <li><span>Issues scanned</span><b>${result.provenance.issuesScanned}</b></li>
          <li><span>Open in scope</span><b>${result.provenance.openIssues}</b></li>
          <li><span>Checks run</span><b>${result.provenance.checksRun}</b></li>
          <li><span>Checks skipped</span><b>${result.provenance.checksSkipped}</b></li>
          <li><span>Development panel</span>${devLabel}</li>
          <li><span>Story points field</span>${pointsLabel}</li>
          ${attestation ? `<li><span>Input hash</span><b class="hash" title="${esc(attestation.inputHash)}">${esc(attestation.inputHash.slice(0, 12))}…</b></li>` : ''}
        </ul>
        ${res?.truncated ? '<p class="provenance-note">Large release: only the first issues were read.</p>' : ''}
        <p class="provenance-note">Read at ${esc(formatTime(result.generatedAt))} · engine ${esc(result.engine || '')} · every finding links to its issue.</p>
        <div class="copy-row">
          <button class="btn subtle" id="copy-brief" type="button">Copy release brief</button>
          <button class="btn ghost" id="copy-attestation" type="button">Copy attestation</button>
          <button class="btn ghost" id="rerun" type="button">Run again</button>
        </div>
      </section>
      ${projectionPanel}
    </div>

    <div class="checks-head">
      <h2>Checks</h2>
      <span>${result.checks.length - skipped} run · ${skipped} skipped</span>
    </div>
    <section class="checks">
      ${result.checks.map(renderCheck).join('')}
    </section>`;

  $('#main').innerHTML = html;

  $('#copy-brief').addEventListener('click', () => copyText(state.brief, 'Release brief copied'));
  const copyAttestation = $('#copy-attestation');
  if (copyAttestation) {
    copyAttestation.addEventListener('click', () =>
      copyText(
        JSON.stringify(
          {
            project: result.project?.key,
            version: result.version ? { id: String(result.version.id ?? ''), name: result.version.name } : null,
            generatedAt: result.generatedAt,
            verdict: result.verdict,
            score: result.score,
            attestation: result.attestation,
          },
          null,
          2
        ),
        'Attestation copied'
      )
    );
  }
  $('#rerun').addEventListener('click', runCheck);
  $('#main').querySelectorAll('.check-row').forEach((row) => {
    row.addEventListener('click', () => {
      const body = row.nextElementSibling;
      const open = row.getAttribute('aria-expanded') === 'true';
      row.setAttribute('aria-expanded', String(!open));
      body.hidden = open;
    });
  });
  $('#footer-meta').textContent = `Last check ${formatTime(result.generatedAt)}`;
}

function releaseLine(release) {
  if (!release) return '';
  const days = release.daysLeft;
  const when = days === 0 ? 'releases today' : days > 0 ? `${days} day${days === 1 ? '' : 's'} to release` : `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} past release`;
  return ` · <b>${esc(when)}</b>`;
}

function renderCheck(check) {
  const items = check.items || [];
  const receipts = items.length
    ? `<ul class="receipts">${items
        .map(
          (item) => `<li>
            <a class="key" href="${issueUrl(item.key)}" target="_blank" rel="noopener">${esc(item.key)}</a>
            <span><span class="receipt-sum">${esc(item.summary)}</span><br><span class="receipt-why">${esc(item.reason)}</span></span>
          </li>`
        )
        .join('')}</ul>`
    : '';
  const more = check.count > items.length ? `<p class="more">+ ${check.count - items.length} more not shown</p>` : '';
  const heuristic = check.heuristic ? ' <span class="badge">heuristic</span>' : '';
  const required = check.required ? ' <span class="req">required</span>' : '';

  return `
    <article class="check" data-status="${esc(check.status)}">
      <button class="check-row" type="button" aria-expanded="false">
        <span class="dot" aria-hidden="true"></span>
        <span class="check-title">${esc(check.title)}${required}${heuristic}</span>
        <span class="check-headline">${esc(check.headline)}</span>
        <span class="check-status">${esc(statusLabel(check.status))}</span>
      </button>
      <div class="check-body" hidden>
        <p class="check-detail">${esc(check.detail)}</p>
        ${receipts}
        ${more}
        <p class="how"><b>How this is measured:</b> ${esc(check.how)}</p>
      </div>
    </article>`;
}

function renderHowList() {
  $('#how-list').innerHTML = CHECK_DEFINITIONS.map(
    ([id, title, question, weight]) => `
      <div class="how-item">
        <b>${esc(title)}</b>
        <span>${esc(question)} · weight ${weight}</span>
      </div>`
  ).join('');
}

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

function issueUrl(key) {
  const base = state.siteUrl ? state.siteUrl.replace(/\/$/, '') : '';
  return `${base}/browse/${encodeURIComponent(key)}`;
}

function statusLabel(status) {
  return { pass: 'Pass', warn: 'Warn', fail: 'Fail', skipped: 'Skipped' }[status] || status;
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openHow() {
  $('#how-modal').hidden = false;
  $('#how-close').focus();
}

function closeHow() {
  $('#how-modal').hidden = true;
}

async function copyText(text, message) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(message || 'Copied');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      toast(message || 'Copied');
    } catch {
      toast('Copy failed — select the text manually');
    }
    document.body.removeChild(area);
  }
}

let toastTimer;
function toast(message) {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function saveSelection() {
  if (state.demo) return;
  try {
    localStorage.setItem('shipwright.selection', JSON.stringify({ projectKey: state.projectKey, versionId: state.versionId }));
  } catch {
    /* storage can be blocked in an iframe; selection persistence is optional */
  }
}

function readSaved() {
  try {
    return JSON.parse(localStorage.getItem('shipwright.selection') || '{}') || {};
  } catch {
    return {};
  }
}
