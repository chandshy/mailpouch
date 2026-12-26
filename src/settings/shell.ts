// src/settings/shell.ts
import nodePath from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { ALL_TOOLS, TOOL_CATEGORIES, TOOL_TIERS, toolsForTier } from "../config/schema.js";
import { agentEditorHtml, agentEditorScript } from "./agent-editor.js";
import { LOCAL_CLIENT_INSTALLERS } from "./client-install.js";
import { buildStyles } from "./styles.js";

const _moduleDir = nodePath.dirname(fileURLToPath(import.meta.url));
const _pkgJsonPath = nodePath.resolve(_moduleDir, "../../package.json");

export function buildShellHtml(csrfToken: string, runningPort = 8766, cspNonce = ""): string {
  const toolsJson = JSON.stringify(ALL_TOOLS);
  const categoriesJson = JSON.stringify(TOOL_CATEGORIES);
  const distIndexPath = JSON.stringify(nodePath.resolve(_moduleDir, "../index.js"));

  let pkgVersion = "unknown";
  let pkgName = "mailpouch";
  try {
    const pkgJson = JSON.parse(readFileSync(_pkgJsonPath, "utf-8")) as { version?: string; name?: string };
    if (pkgJson.version) pkgVersion = pkgJson.version;
    if (pkgJson.name)    pkgName    = pkgJson.name;
  } catch { /* use defaults */ }
  const pkgVersionJson  = JSON.stringify(pkgVersion);
  const pkgNameJson     = JSON.stringify(pkgName);
  const runningPortJson = JSON.stringify(runningPort);

  return `<!DOCTYPE html>
<!-- NEW WIZARD UI -->
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="csrf-token" content="${csrfToken}">
<title>mailpouch — Settings</title>
${buildStyles(cspNonce)}
</head>
<body>

<header>
  <div class="logo-wrap">
    <div class="logo-icon">✉</div>
    <div>
      <div class="header-title">mailpouch</div>
      <div class="header-subtitle">Settings</div>
    </div>
  </div>
  <div class="header-spacer"></div>
  <div class="status-pill" id="header-status">
    <div class="dot" id="config-dot"></div>
    <span id="config-status-text">Loading…</span>
  </div>
  <a href="/agent-setup"
     target="_blank"
     rel="noopener"
     class="btn-agent-ref"
     title="Integration reference for AI agents — share this URL with your agent so it has a copy-paste-ready guide to connect">
    For your Agent ↗
  </a>
  <button class="btn-shutdown" id="shutdown-btn" data-action="shutdownServer" title="Stop the settings server">⏹ Shutdown</button>
</header>

<!-- ══ POST-SETUP NAV (hidden until config saved) ══ -->
<nav id="main-nav" style="display:none">
  <button class="active" data-tab="setup">Setup</button>
  <button data-tab="accounts">Accounts</button>
  <button data-tab="permissions">Permissions</button>
  <button data-tab="agents">
    Agents
    <span id="agents-pending-badge" style="display:none;background:#ef4444;color:#fff;border-radius:10px;padding:2px 7px;margin-left:6px;font-size:11px;font-weight:700">0</span>
  </button>
  <button data-tab="status">Status</button>
  <button id="logs-tab-btn" style="display:none" data-tab="logs">Logs</button>
</nav>

<!-- ══ ESCALATION BANNER (shown on all views when pending) ══ -->
<div id="escalation-banner">
  <div class="escalation-banner-title">
    <span>⚠</span>
    <span>AI Permission Escalation Request — Human Approval Required</span>
  </div>
  <div id="escalation-cards"></div>
</div>

<!-- TLS warning banner -->
<div id="tls-warning" style="display:none;background:#ff6b00;color:white;padding:8px 16px;font-size:0.9em">
  &#9888; TLS certificate validation is disabled. Configure the Bridge Certificate Path in Settings &rarr; Connection to secure your connection.
</div>

<div id="wizard-view"></div>

<div id="settings-view" style="display:none">
<main>
<section id="setup" class="active"></section>
<section id="permissions"></section>
<section id="accounts"></section>
<section id="agents"></section>
<section id="status"></section>
<section id="logs"></section>
</main>
</div>

<div id="toast" role="status" aria-live="polite"></div>

<script nonce="${cspNonce}">
(function() {
  ${agentEditorScript()}

  // ── Constants ─────────────────────────────────────────────────────────────
  const ALL_TOOLS  = ${toolsJson};
  const CATEGORIES = ${categoriesJson};
  const TIER_TOOLS = ${JSON.stringify(Object.fromEntries(TOOL_TIERS.map(tier => [tier, [...toolsForTier(tier)]])))};
  const TIER_NAMES = { core:'Core', extended:'Extended', complete:'Complete' };
  const __distIndexPath = ${distIndexPath};
  const PKG_VERSION   = ${pkgVersionJson};
  const PKG_NAME      = ${pkgNameJson};
  const RUNNING_PORT  = ${runningPortJson};

  // ── State ─────────────────────────────────────────────────────────────────
  let cfg            = null;
  let toolEnabled    = {};
  let toolRate       = {};
  let customSnapshot = null; // saved custom tool state, keyed by tool name
  let _accountsById  = {};
  let mailboxRevision = 0;
  let __mpReloading  = false;
  let __mpLanSessionNoticeShown = false;
  // Empty auxiliary-secret inputs normally mean "not disclosed; retain".
  // Only the explicit Clear controls below set one of these flags.
  let pendingAuxiliarySecretClears = { simpleloginApiKey: false, passAccessToken: false };

  // Wizard in-progress state
  const W = {
    smtpHost: 'localhost', smtpPort: 1025,
    imapHost: 'localhost', imapPort: 1143,
    certPath: '',
    username: '', debug: false,
    preset: 'read_only',
    bridgeTested: false,
    credsSaved: false,
    presetSaved: false,
  };

  // ── CSRF ──────────────────────────────────────────────────────────────────
  const CSRF = document.querySelector('meta[name="csrf-token"]')?.content || '';

  // Auto-recover from stale CSRF tokens. The server's CSRF token is minted
  // per-process — when the daemon restarts (e.g. after install-update or a
  // crash), any open settings tab holds a token the new process rejects with
  // 403 { code: "session_expired" }. Without this wrapper the user sees a
  // raw "Missing or invalid CSRF token" alert and has no idea what to do;
  // with it, the page silently reloads and picks up the fresh token. Guarded
  // by __mpReloading so concurrent mutations only trigger one reload.
  (function installCsrfAutoReload() {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function(...args) {
      const response = await originalFetch(...args);
      if (response.status === 403 && !__mpReloading) {
        try {
          const clone = response.clone();
          const body = await clone.json();
          if (body && body.code === 'session_expired') {
            __mpReloading = true;
            try { window.location.reload(); } catch (_) { /* ignore */ }
          }
        } catch (_) { /* not JSON — not ours */ }
      }
      // LAN browser sessions live only in the settings-server process. After
      // that process restarts, the HttpOnly cookie is deliberately useless;
      // reloading cannot recover because the bootstrap bearer was removed from
      // the URL. Give the operator the actionable next step instead of making
      // each individual fetch failure look unrelated.
      if (response.status === 401 && !__mpLanSessionNoticeShown) {
        try {
          const clone = response.clone();
          const body = await clone.json();
          if (body && body.code === 'lan_session_required') {
            __mpLanSessionNoticeShown = true;
            toast('LAN settings session expired. Reopen the secure settings URL shown by mailpouch.', 'warn');
          }
        } catch (_) { /* not JSON — not ours */ }
      }
      return response;
    };
  })();

  // ── Central event delegation ───────────────────────────────────────────────
  // CSP3: when a nonce is present in script-src, 'unsafe-inline' is completely
  // ignored for ALL inline scripts including event handlers. All button wiring
  // must go through these delegated listeners — no onclick= attributes anywhere.
  document.addEventListener('click', function(e) {
    const tabEl = e.target.closest('[data-tab]');
    if (tabEl && !tabEl.disabled) { e.preventDefault(); showTab(tabEl.dataset.tab, tabEl); return; }
    const el = e.target.closest('[data-action]');
    if (el && !el.disabled) { e.preventDefault(); _dispatch(el.dataset.action, el); }
  });
  document.addEventListener('input', function(e) {
    const el = e.target.closest('[data-input]');
    if (el) _dispatch(el.dataset.input, el);
  });
  // Replaces former inline onsubmit="return false" handlers (CSP nonce'd
  // script-src ignores 'unsafe-inline' event-handler attributes).
  document.addEventListener('submit', function(e) {
    if (e.target.closest('[data-submit]')) e.preventDefault();
  });
  document.addEventListener('change', function(e) {
    const el = e.target.closest('[data-change]');
    if (el) _dispatch(el.dataset.change, el);
  });

  function _dispatch(action, el) {
    switch (action) {
      // Shared confirm modal
      case 'confirmModalOk':            return confirmModalOk();
      case 'confirmModalCancel':        return confirmModalCancel();
      // Shell / view
      case 'shutdownServer':            return shutdownServer();
      case 'openSettingsView':          return openSettingsView();
      // Setup tab
      case 'saveSetup':                 return saveSetup();
      case 'testConnections':           return testConnections();
      case 'detectCertPath':            return detectCertPath();
      case 'searchBridgePath':          return searchBridgePath();
      case 'togglePw':                  return togglePw(el.dataset.target);
      case 'clearAuxiliarySecret':      return clearAuxiliarySecret(el.dataset.secret);
      case 'uploadCertBridge':          return document.getElementById('bridge-cert-file').click();
      case 'setMode':                   return setMode(el.dataset.mode);
      case 'updateSmtpTokenVisibility': return updateSmtpTokenVisibility();
      case 'checkPortMismatch':         return checkPortMismatch();
      case 'resetPort':                 return void (document.getElementById(el.dataset.field).value = el.dataset.value);
      // Permissions tab
      case 'previewTier':               return previewTier();
      case 'saveTier':                  return saveTier();
      case 'savePermissions':           return savePermissions();
      case 'applyPreset':               return applyPreset(el.dataset.preset);
      case 'restoreCustom':             return restoreCustom();
      case 'toggleCategory':            return toggleCategory(el);
      case 'toggleCategoryAll':         return toggleCategoryAll(el.dataset.cat, el.checked);
      case 'onToolToggle':              return onToolToggle(el.dataset.tool, el.checked);
      // Accounts tab
      case 'openAccountForm':           return openAccountForm(el.dataset.providerType, null);
      case 'editAccount':               return editAccount(el.dataset.id);
      case 'deleteAccountConfirm':      return deleteAccountConfirm(el.dataset.id);
      case 'activateAccount':           return activateAccount(el.dataset.id);
      case 'closeAccountForm':          return closeAccountForm();
      case 'saveAccountForm':           return saveAccountForm();
      case 'detectCertPathAf':          return detectCertPath('af-cert');
      case 'uploadCertAf':              return document.getElementById('af-cert-file').click();
      // Agents tab
      case 'refreshAgents':             return refreshAgents();
      case 'switchAgentFilter':         return switchAgentFilter(el.dataset.filter);
      case 'denyGrant':                 return denyGrant(el.dataset.id);
      case 'revokeGrant':               return revokeGrant(el.dataset.id);
      case 'openGrantModal':            return openGrantModal(el.dataset.id);
      case 'updateGrantDuration':       return updateGrantDuration();
      case 'updateGrantTools':          return updateGrantTools();
      case 'changeGrantTool':           return changeGrantTool(el);
      case 'changeGrantCap':            return changeGrantCap(el);
      case 'resetGrantTools':           return resetGrantTools();
      case 'filterGrantTools':          return filterGrantTools();
      case 'closeGrantModal':           return closeGrantModal();
      case 'submitGrantModal':          return submitGrantModal();
      case 'openServiceAccountModal':   return openGrantModal();
      case 'closeServiceAccountModal':  return closeServiceAccountModal();
      case 'revokeServiceAccount':      return revokeServiceAccount(el.dataset.id);
      case 'copySecret':                return copySecret();
      case 'copyServiceBearer':         return copyServiceBearer();
      case 'copyServiceSnippet':        return copyServiceSnippet();
      // Escalations
      case 'approveEscalation':         return approveEscalation(el.dataset.id);
      case 'denyEscalation':            return denyEscalation(el.dataset.id);
      case 'confirmInput':              return onConfirmInput(el.dataset.id);
      // Status tab
      case 'runStatusCheck':            return runStatusCheck();
      case 'checkForUpdates':           return checkForUpdates();
      case 'installUpdate':             return installUpdate();
      case 'resetConfig':               return resetConfig();
      case 'copySnippet':               return copySnippet();
      // Logs tab
      case 'logGoFirst':                return logGoFirst();
      case 'logGoPrev':                 return logGoPrev();
      case 'logGoNext':                 return logGoNext();
      case 'logGoLast':                 return logGoLast();
      case 'logToggleFollow':           return logToggleFollow();
      case 'logClear':                  return logClear();
      case 'rlResetDefaults':           return rlResetDefaults();
      case 'rlSave':                    return rlSave();
      // Wizard
      case 'wizGo':                     return wizGo(parseInt(el.dataset.step, 10));
      case 'wizDetectCert':             return wizDetectCert();
      case 'wizUploadCertClick':        return document.getElementById('wiz-cert-file').click();
      case 'wizSearchBridgePath':       return wizSearchBridgePath();
      case 'wizTestBridge':             return wizTestBridge();
      case 'wizSaveCreds':              return wizSaveCreds();
      case 'wizSavePreset':             return wizSavePreset();
      case 'wizFinalSave':              return wizFinalSave();
      case 'wizCopySnippet':            return wizCopySnippet();
      case 'wizSetTransport':           return wizSetTransport(el);
      case 'setClientTransport':        return setClientTransport(el);
      case 'selectInstaller':           return selectInstaller(el.dataset.group);
      case 'installClient':             return installClient(el.dataset.group, false);
      case 'restartClient':             return installClient(el.dataset.group, true);
      case 'copyClientSnippet':         return copyClientSnippet();
      // File input change events
      case 'uploadCertChange':          return uploadCert(el, el.dataset.target);
      case 'wizUploadCertChange':       return wizUploadCert(el);
      // Input events
      case 'wizClearErrorUsername':     return wizClearError('wiz-username');
      case 'wizClearErrorPassword':     return wizClearError('wiz-password');
    }
  }

  // ── Tab lazy-loading ──────────────────────────────────────────────────────
  const _tabLoaded = new Set();
  const _tabLoading = new Map(); // in-flight fetch promises — dedup concurrent clicks

  async function ensureTabLoaded(id) {
    if (_tabLoaded.has(id)) return;
    if (_tabLoading.has(id)) { await _tabLoading.get(id); return; }
    const targetEl = id === 'wizard'
      ? document.getElementById('wizard-view')
      : document.getElementById(id);
    if (!targetEl) return;
    targetEl.innerHTML = '<div class="hint" style="padding:30px;text-align:center">Loading…</div>';
    const p = (async () => {
      try {
        const r = await fetch('/api/tab/' + id, { headers: { 'x-csrf-token': CSRF } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const { html } = await r.json();
        targetEl.innerHTML = html;
        _tabLoaded.add(id);
        if (id === 'permissions') { buildCategoryUI(); if (cfg) populatePermissions(cfg); }
        if (id === 'setup') { ccApplyDaemonMode(); }
      } catch (e) {
        // A fetch that rejects (vs. a non-2xx response, which we throw as
        // "HTTP <code>") means the settings server is gone — the backing
        // mailpouch process stopped or restarted while this page stayed open.
        // Show an actionable message instead of the raw "TypeError: Failed to
        // fetch" the browser produces.
        var unreachable = (e instanceof TypeError) || /Failed to fetch|NetworkError|Load failed/i.test(String((e && e.message) || e));
        targetEl.innerHTML = unreachable
          ? '<div class="alert alert-warn">The settings server is no longer reachable — mailpouch may have stopped or restarted. Restart mailpouch and reload this page.</div>'
          : '<div class="alert alert-warn">Failed to load tab: ' + escHtml(String(e)) + '</div>';
      } finally {
        _tabLoading.delete(id);
      }
    })();
    _tabLoading.set(id, p);
    await p;
  }

  // ── Boot ──────────────────────────────────────────────────────────────────
  window.addEventListener('DOMContentLoaded', async () => {
    let st;
    try { st = await fetch('/api/status').then(r => r.json()); } catch { st = { hasConfig: false }; }
    if (st.hasConfig) {
      await openSettingsView();
    } else {
      await ensureTabLoaded('wizard');
      document.getElementById('wizard-view').style.display = 'flex';
      document.getElementById('settings-view').style.display = 'none';
      wizShowStep(0);
    }
    loadEscalations();
    loadAuditLog();
    setInterval(loadEscalations, 15_000);
    // Deep-link: an auto-opened approval window points at #agents so the user
    // lands directly on the Agents tab to approve/deny the new connection.
    maybeOpenHashTab();
  });

  // Focus a tab from the URL hash (e.g. #agents). Used by the auto-opened
  // approval window and by manual navigation to #agents.
  function maybeOpenHashTab() {
    const id = (location.hash || '').replace(/^#/, '').split('/')[0];
    if (!id) return;
    const btn = document.querySelector('[data-tab="' + id + '"]');
    if (btn && !btn.disabled) showTab(id, btn);
  }
  window.addEventListener('hashchange', maybeOpenHashTab);

  async function refresh() {
    try {
      const r = await fetch('/api/config');
      cfg = await r.json();
      if (_tabLoaded.has('setup'))       populateSetup(cfg);
      if (_tabLoaded.has('permissions')) populatePermissions(cfg);
      if (_tabLoaded.has('status'))      { populateStatus(cfg); populateResponseLimits(cfg); }
      updateHeaderStatus(true);
    } catch {
      updateHeaderStatus(false);
    }
  }

  // ── View switching ─────────────────────────────────────────────────────────
  async function openSettingsView() {
    document.getElementById('wizard-view').style.display = 'none';
    document.getElementById('settings-view').style.display = '';
    document.getElementById('main-nav').style.display = '';
    await ensureTabLoaded('setup');
    await refresh();
  }

  async function showTab(id, btn) {
    await ensureTabLoaded(id);
    document.querySelectorAll('#settings-view section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('#main-nav button').forEach(b => b.classList.remove('active'));
    document.getElementById(id).classList.add('active');
    if (btn) btn.classList.add('active');
    if (id === 'status')   { populateStatus(cfg); loadAuditLog(); }
    if (id === 'agents')   { refreshAgents(); }
    if (id === 'accounts') { refreshAccounts(); }
    if (id === 'logs')     { logInit(); }
    else                   { logStopFollow(); }
  }

  // ══ ACCOUNTS TAB LOGIC ═══════════════════════════════════════════════════
  async function refreshAccounts(editedId) {
    const r = await fetch('/api/accounts');
    const body = await r.json();
    const list = document.getElementById('accounts-list');
    const rows = body.accounts || [];
    const activeId = body.activeAccountId;
    // Refresh only the mailbox fields. Leave drafts on other tabs intact.
    if (cfg && rows.length) {
      const changed = (activeMailbox(cfg).id || 'primary') !== activeId || editedId === activeId;
      cfg.activeAccountId = activeId;
      cfg.accounts = rows;
      if (changed) populateMailbox(activeMailbox(cfg));
    }
    if (!rows.length) {
      list.innerHTML = '<div class="hint" style="text-align:center;padding:30px">No accounts configured.</div>';
      return;
    }
    const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    list.innerHTML = rows.map(a => {
      const active = a.id === activeId;
      const buttons =
        (active ? '' : '<button class="btn btn-primary" data-action="activateAccount" data-id="' + esc(a.id) + '">Activate</button>') +
        '<button class="btn btn-ghost" data-action="editAccount" data-id="' + esc(a.id) + '">Edit</button>' +
        (!active ? '<button class="btn btn-ghost" data-action="deleteAccountConfirm" data-id="' + esc(a.id) + '">Delete</button>' : '');
      const last = a.lastCheckedAt ? ' · last check ' + new Date(a.lastCheckedAt).toLocaleString() + ' · ' + esc(a.lastCheckResult || '') : '';
      return (
        '<div class="card" style="padding:12px;border:1px solid #333;border-radius:8px;' + (active ? 'border-color:#6D4AFF' : '') + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:start;gap:12px">' +
            '<div>' +
              '<div style="font-weight:600">' + (active ? '🟣 ' : '') + esc(a.name) + ' <span style="color:#888;font-size:12px">(' + esc(a.providerType) + ')</span></div>' +
              '<div style="font-size:12px;color:#888;margin-top:4px">' +
                'IMAP ' + esc(a.imapHost) + ':' + esc(a.imapPort) + ' · SMTP ' + esc(a.smtpHost) + ':' + esc(a.smtpPort) +
                ' · ' + esc(a.username) + last +
              '</div>' +
            '</div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap">' + buttons + '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
    _accountsById = {};
    for (const a of rows) _accountsById[a.id] = a;
  }

  function openAccountForm(providerType, id) {
    const isEdit = !!id;
    document.getElementById('af-title').textContent = isEdit ? 'Edit account' : 'Add account';
    document.getElementById('af-id').value = id || '';
    document.getElementById('af-provider').value = providerType;
    document.getElementById('af-cert-row').style.display = providerType === 'proton-bridge' ? '' : 'none';

    if (isEdit && _accountsById && _accountsById[id]) {
      const a = _accountsById[id];
      document.getElementById('af-name').value = a.name || '';
      document.getElementById('af-imap-host').value = a.imapHost || '';
      document.getElementById('af-imap-port').value = a.imapPort || '';
      document.getElementById('af-smtp-host').value = a.smtpHost || '';
      document.getElementById('af-smtp-port').value = a.smtpPort || '';
      document.getElementById('af-username').value = a.username || '';
      document.getElementById('af-password').value = '';
      document.getElementById('af-cert').value = a.bridgeCertPath || '';
    } else {
      // Pre-fill sensible defaults for the chosen provider.
      document.getElementById('af-name').value = '';
      document.getElementById('af-username').value = '';
      document.getElementById('af-password').value = '';
      document.getElementById('af-cert').value = '';
      if (providerType === 'proton-bridge') {
        document.getElementById('af-imap-host').value = '127.0.0.1';
        document.getElementById('af-imap-port').value = '1143';
        document.getElementById('af-smtp-host').value = '127.0.0.1';
        document.getElementById('af-smtp-port').value = '1025';
      } else {
        document.getElementById('af-imap-host').value = '';
        document.getElementById('af-imap-port').value = '993';
        document.getElementById('af-smtp-host').value = '';
        document.getElementById('af-smtp-port').value = '587';
      }
    }
    document.getElementById('account-form-backdrop').style.display = 'block';
  }

  function editAccount(id) {
    const a = (_accountsById || {})[id];
    if (!a) return;
    openAccountForm(a.providerType, id);
  }

  function closeAccountForm() {
    document.getElementById('account-form-backdrop').style.display = 'none';
  }

  async function saveAccountForm() {
    const id = document.getElementById('af-id').value;
    const isEdit = !!id;
    const body = {
      configResetGeneration: cfg?.configResetGeneration ?? 0,
      name: document.getElementById('af-name').value.trim(),
      providerType: document.getElementById('af-provider').value,
      imapHost: document.getElementById('af-imap-host').value.trim(),
      imapPort: parseInt(document.getElementById('af-imap-port').value, 10) || 0,
      smtpHost: document.getElementById('af-smtp-host').value.trim(),
      smtpPort: parseInt(document.getElementById('af-smtp-port').value, 10) || 0,
      username: document.getElementById('af-username').value.trim(),
      password: document.getElementById('af-password').value,
      bridgeCertPath: document.getElementById('af-cert').value.trim() || undefined,
    };
    if (!body.name) { toast('Name is required.', 'err'); return; }
    const url = isEdit ? '/api/accounts/' + encodeURIComponent(id) : '/api/accounts';
    const method = isEdit ? 'PATCH' : 'POST';
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      if (__mpReloading) return;
      const errBody = await r.json().catch(() => null);
      toast('Save failed: ' + (errBody?.error || r.status), 'err');
      return;
    }
    const result = await r.json().catch(() => null);
    closeAccountForm();
    await refreshAccounts(id);
    if (result?.restartRequired === true) {
      toast('Account saved. Restart the MCP server before using this change.', 'ok');
    } else {
      toast(isEdit ? 'Account updated.' : 'Account added.', 'ok');
    }
  }

  function activateAccount(id) {
    showConfirm({
      title: 'Switch active account?',
      body:  'New tool calls will use this account by default when the running server can switch live. Existing calls are not interrupted; otherwise you will be asked to restart.',
      label: 'Switch account',
      btnClass: 'btn-primary',
      onConfirm: async () => {
        const r = await fetch('/api/accounts/' + encodeURIComponent(id) + '/activate', {
          method: 'POST',
          headers: { 'X-CSRF-Token': CSRF },
        });
        const result = await r.json().catch(() => null);
        if (!r.ok) {
          if (__mpReloading) return;
          toast('Activate failed: ' + (result?.error || r.status), 'err');
          return;
        }
        await refreshAccounts(id);
        // Fail closed: a successful response without an explicit false
        // cannot prove that this process rebound every account-scoped service.
        if (result?.restartRequired !== false) {
          toast('Active account saved. Restart the MCP server to apply it (Tray → Quit then relaunch, or restart_server tool).', 'ok');
        } else {
          toast('Active account switched. New tool calls now use it by default.', 'ok');
        }
      },
    });
  }

  function deleteAccountConfirm(id) {
    showConfirm({
      title: 'Delete account?',
      body:  'This removes the server\\'s ability to connect to it. The active account cannot be deleted.',
      label: 'Delete',
      onConfirm: async () => {
        const r = await fetch('/api/accounts/' + encodeURIComponent(id), {
          method: 'DELETE',
          headers: { 'X-CSRF-Token': CSRF },
        });
        const result = await r.json().catch(() => null);
        if (!r.ok) {
          if (__mpReloading) return;
          toast('Delete failed: ' + (result?.error || r.status), 'err');
          return;
        }
        refreshAccounts();
        if (result?.restartRequired === true) {
          toast('Account deleted. Restart the MCP server before relying on the updated account list.', 'ok');
        } else {
          toast('Account deleted.', 'ok');
        }
      },
    });
  }

  // ══ AGENTS TAB LOGIC ══════════════════════════════════════════════════════
  let agentFilter = null;
  let agentRows = [];
  let agentDefaults = null;
  let agentEventSource = null;
  let agentRefreshId = 0;

  function switchAgentFilter(which) {
    agentFilter = which;
    refreshAgents();
  }

  async function refreshAgents() {
    const run = ++agentRefreshId;
    const container = document.getElementById('agents-list');
    try {
      const r = await fetch('/api/agents');
      const body = await r.json();
      if (run !== agentRefreshId) return;
      if (!r.ok) throw new Error(body.error || 'Agent settings unavailable.');
      agentRows = body.grants;
      agentDefaults = { ...body.permissions, tier:body.toolTier, tierOverride:body.tierOverride };
      const counts = {pending:0, active:0, expired:0, revoked:0};
      for (const agent of agentRows) counts[agent.status]++;
      if (!agentFilter) agentFilter = counts.pending ? 'pending' : 'active';
      for (const status of Object.keys(counts)) {
        document.getElementById('ag-count-' + status).textContent = counts[status];
      }
      for (const button of document.querySelectorAll('[data-action="switchAgentFilter"]')) {
        button.setAttribute('aria-pressed', String(button.dataset.filter === agentFilter));
      }
      setPendingBadge(counts.pending);
      document.getElementById('ag-create').disabled = false;
      document.getElementById('agents-audit').hidden = agentFilter !== 'audit';
      container.hidden = agentFilter === 'audit';
      if (agentFilter === 'audit') await loadAgentAudit();
      else renderAgents(agentRows.filter(g => g.status === agentFilter));
    } catch (err) {
      if (run !== agentRefreshId) return;
      container.hidden = false;
      container.textContent = err.message + ' Use Refresh to retry.';
      document.getElementById('ag-create').disabled = true;
    }
  }

  async function updatePendingBadge() {
    try {
      const r = await fetch('/api/agents?status=pending');
      if (r.ok) setPendingBadge((await r.json()).grants.length);
    } catch { /* Retry when the Agents tab opens. */ }
  }

  function setPendingBadge(count) {
    const badge = document.getElementById('agents-pending-badge');
    if (!badge) return;
    badge.textContent = String(count);
    badge.style.display = count ? '' : 'none';
  }

  function renderAgents(grants) {
    const list = document.getElementById('agents-list');
    if (!grants.length) {
      list.innerHTML = '<p class="ag-empty">' + (agentFilter === 'pending'
        ? 'No agents are waiting for approval.' : 'No ' + escHtml(agentFilter) + ' agents.') + '</p>';
      return;
    }
    list.innerHTML = grants.map(g => {
      const pending = g.status === 'pending';
      const local = g.transport === 'stdio' || g.clientId.startsWith('stdio:');
      const kind = g.isServiceAccount ? 'Service account' : local ? 'Local client' : 'Remote client';
      const id = escHtml(g.clientId);
      const when = value => new Date(value).toLocaleString();
      const client = g.mcpClientName ? g.mcpClientName + (g.mcpClientVersion ? ' v' + g.mcpClientVersion : '') : '';
      const origin = [kind, client, g.registeredFromIp, g.lastConnectedAt && 'Connected ' + when(g.lastConnectedAt)].filter(Boolean);
      const usage = pending ? 'Registered ' + when(g.createdAt) :
        [g.totalCalls + ' calls', g.lastCallAt ? 'Last used ' + when(g.lastCallAt) : 'Never used',
         g.conditions?.expiresAt ? 'Expiry ' + when(g.conditions.expiresAt) : 'No expiry'].join(' · ');
      const note = (g.isServiceAccount && g.note === 'service account (client_credentials)') ? '' : g.note;
      const action = (label, handler, primary = false) =>
        '<button class="btn ' + (primary ? 'btn-primary' : 'btn-ghost') + '" data-action="' + handler + '" data-id="' + id + '">' + label + '</button>';
      const buttons = pending ? action('Review permissions', 'openGrantModal', true) + action('Deny', 'denyGrant') :
        g.status === 'revoked' ? '' :
        action(g.status === 'expired' ? 'Renew access' : 'Edit permissions', 'openGrantModal') +
        action('Revoke', g.isServiceAccount ? 'revokeServiceAccount' : 'revokeGrant');
      const summary = pending || g.status === 'revoked' ? '' : grantLabels[g.preset] + ' · ' +
        grantToolSummary(grantModalState(g, grantAliases), agentDefaults);
      return '<div class="ag-row"><div class="ag-info"><h3>' + escHtml(g.clientName) + '</h3>' +
        '<div>' + escHtml(origin.join(' · ')) + '</div>' +
        (summary ? '<div class="ag-policy">' + escHtml(summary) + '</div>' : '') +
        '<div>' + escHtml(usage) + '</div><code>' + id + '</code>' +
        (note ? '<div>' + escHtml(note) + '</div>' : '') +
        '</div><div class="ag-actions">' + buttons + '</div></div>';
    }).join('');
  }

  async function loadAgentAudit() {
    const r = await fetch('/api/agents/audit?limit=200');
    const body = await r.json();
    const rows = body.rows || [];
    const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    const tbody = document.getElementById('agents-audit-body');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:30px;color:#888">No calls logged yet.</td></tr>';
      return;
    }
    tbody.innerHTML = rows.slice().reverse().map(r => {
      const d = new Date(r.ts);
      const when = d.toLocaleString('en-US', { timeZone: 'America/New_York' });
      const ok = r.ok ? '<span style="color:#10b981">ok</span>' : '<span style="color:#ef4444">blocked: ' + esc(r.blockedReason || '?') + '</span>';
      return '<tr>' +
        '<td style="padding:5px;border-bottom:1px solid #222">' + esc(when) + '</td>' +
        '<td style="padding:5px;border-bottom:1px solid #222">' + esc(r.clientName || r.clientId) + '</td>' +
        '<td style="padding:5px;border-bottom:1px solid #222"><code>' + esc(r.tool) + '</code></td>' +
        '<td style="padding:5px;border-bottom:1px solid #222">' + ok + '</td>' +
        '<td style="padding:5px;border-bottom:1px solid #222;text-align:right">' + esc(r.durMs) + '</td>' +
      '</tr>';
    }).join('');
  }

  function denyGrant(clientId) {
    showConfirm({
      title: 'Deny agent?',
      body:  'This agent will be unable to call any tools.',
      label: 'Deny',
      onConfirm: async () => {
        const r = await fetch('/api/agents/' + encodeURIComponent(clientId) + '/deny', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
          body: '{}'
        });
        if (!r.ok) { toast('Deny failed: ' + (await r.text()), 'err'); return; }
        refreshAgents();
      },
    });
  }

  function revokeGrant(clientId) {
    showConfirm({
      title: 'Revoke access?',
      body:  'Currently running tool calls will finish; the next one will be denied.',
      label: 'Revoke',
      onConfirm: async () => {
        const r = await fetch('/api/agents/' + encodeURIComponent(clientId) + '/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF }
        });
        if (!r.ok) { toast('Revoke failed: ' + (await r.text()), 'err'); return; }
        refreshAgents();
      },
    });
  }

  let _saTemplates = [];

  function renderSelectedSaTemplate() {
    const sel = document.getElementById('sa-client-select');
    const pathEl = document.getElementById('sa-snippet-path');
    const notesEl = document.getElementById('sa-snippet-notes');
    const codeEl = document.getElementById('sa-out-snippet');
    const envWrap = document.getElementById('sa-env-wrap');
    const envEl = document.getElementById('sa-out-env');
    if (!sel || !codeEl) return;
    const tpl = _saTemplates.find(t => t.id === sel.value) || _saTemplates[0];
    if (!tpl) return;
    if (pathEl) pathEl.textContent = tpl.configPath || '';
    if (notesEl) notesEl.textContent = tpl.notes || '';
    codeEl.textContent = tpl.snippet || '';
    if (envWrap && envEl) {
      if (tpl.envSnippet) {
        envWrap.style.display = '';
        envEl.textContent = tpl.envSnippet;
      } else {
        envWrap.style.display = 'none';
        envEl.textContent = '';
      }
    }
  }

  function closeServiceAccountModal() {
    _saTemplates = [];
    for (const id of ['sa-out-id','sa-out-secret','sa-out-bearer','sa-out-env','sa-out-snippet']) {
      document.getElementById(id).textContent = '';
    }
    document.getElementById('sa-modal').close();
  }

  function revealServiceAccount(body) {
    const modal = document.getElementById('sa-modal');
    modal.oncancel = event => { event.preventDefault(); closeServiceAccountModal(); };
    modal.showModal();
    document.getElementById('sa-out-id').textContent = body.clientId;
    document.getElementById('sa-out-secret').textContent = body.clientSecret;
    const bearerEl = document.getElementById('sa-out-bearer');
    if (bearerEl) bearerEl.textContent = body.bearerToken || '';
    _saTemplates = Array.isArray(body.templates) ? body.templates : [];
    const sel = document.getElementById('sa-client-select');
    if (sel) {
      sel.textContent = '';
      for (const tpl of _saTemplates) {
        const opt = document.createElement('option');
        opt.value = tpl.id;
        opt.textContent = tpl.label;
        sel.appendChild(opt);
      }
      sel.onchange = renderSelectedSaTemplate;
      renderSelectedSaTemplate();
    }
  }

  function copyServiceBearer() {
    const bearer = document.getElementById('sa-out-bearer')?.textContent || '';
    navigator.clipboard.writeText(bearer)
      .then(() => toast('Copied dedicated Bearer token to clipboard.', 'ok'))
      .catch(() => toast('Copy failed — select the text manually.', 'err'));
  }

  function copyServiceSnippet() {
    const snippet = document.getElementById('sa-out-snippet')?.textContent || '';
    navigator.clipboard.writeText(snippet)
      .then(() => toast('Copied client config snippet to clipboard.', 'ok'))
      .catch(() => toast('Copy failed — select the text manually.', 'err'));
  }

  function copySecret() {
    const id = document.getElementById('sa-out-id').textContent || '';
    const secret = document.getElementById('sa-out-secret').textContent || '';
    navigator.clipboard.writeText('client_id=' + id + '\\nclient_secret=' + secret)
      .then(() => toast('Copied client_id + client_secret to clipboard.', 'ok'))
      .catch(() => toast('Copy failed — select the text manually.', 'err'));
  }

  function revokeServiceAccount(clientId) {
    showConfirm({
      title: 'Revoke service account?',
      body:  'Deletes the credential and revokes its grant. The client_secret stops working immediately and cannot be recovered — you would have to issue a new account.',
      label: 'Revoke',
      onConfirm: async () => {
        const r = await fetch('/api/agents/service-account/' + encodeURIComponent(clientId) + '/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF }
        });
        if (!r.ok) { toast('Revoke failed: ' + (await r.text()), 'err'); return; }
        refreshAgents();
      },
    });
  }

  // SSE subscription — live-update the Agents tab and the nav badge.
  function subscribeAgentEvents() {
    if (agentEventSource) return;
    try {
      agentEventSource = new EventSource('/api/notifications');
      agentEventSource.onerror = () => { /* swallow — browser auto-reconnects */ };
      const refresh = () => document.getElementById('agents').classList.contains('active') ? refreshAgents() : updatePendingBadge();
      for (const kind of ['grant-created','grant-approved','grant-denied','grant-revoked','grant-expired']) {
        agentEventSource.addEventListener(kind, refresh);
      }
    } catch (e) { /* SSE unavailable — poll-on-tab-show still works */ }
  }
  subscribeAgentEvents();
  updatePendingBadge();

  // ── Header status ─────────────────────────────────────────────────────────
  function updateHeaderStatus(ok) {
    document.getElementById('config-dot').className        = 'dot ' + (ok ? 'ok' : 'err');
    document.getElementById('config-status-text').textContent = ok ? 'Config loaded' : 'Not connected';
  }

  // ══ WIZARD LOGIC ══════════════════════════════════════════════════════════

  const STEP_LABELS = ['Welcome','Bridge','Account','Permissions','Review','Done'];
  const STEP_COUNT  = 6;

  function wizShowStep(n) {
    // Hide all panels
    document.querySelectorAll('.wiz-panel').forEach((el, i) => {
      el.classList.toggle('active', i === n);
    });
    // Update nodes
    for (let i = 0; i < STEP_COUNT; i++) {
      const node = document.getElementById('wnode-' + i);
      if (!node) continue;
      node.className = 'wiz-step-node' +
        (i === n ? ' active' : i < n ? ' done' : '');
      node.querySelector('.wiz-step-circle').textContent =
        i < n ? '✓' : String(i + 1);
    }
    // Progress fill
    document.getElementById('wiz-progress-fill').style.transform = 'scaleX(' + n / (STEP_COUNT - 1) + ')';
    // Focus first focusable element
    const panel = document.getElementById('wpanel-' + n);
    if (panel) {
      const first = panel.querySelector('input:not([disabled]),button:not([disabled])');
      if (first) setTimeout(() => first.focus(), 80);
    }
    // Step-specific setup
    if (n === 4) wizBuildReview();
    if (n === 5) wizBuildSnippet();
  }

  function wizGo(n) { wizShowStep(n); }

  // ── Step 2: Bridge test ───────────────────────────────────────────────────
  async function wizTestBridge() {
    const btn  = document.getElementById('wiz-test-bridge-btn');
    const hint = document.getElementById('bridge-hint');
    const smtpRow = document.getElementById('smtp-row');
    const imapRow = document.getElementById('imap-row');
    const smtpSt  = document.getElementById('smtp-conn-status');
    const imapSt  = document.getElementById('imap-conn-status');
    const nextBtn = document.getElementById('wiz-bridge-next');

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Testing…';
    smtpSt.className = 'conn-row-status idle'; smtpSt.textContent = 'Checking…';
    imapSt.className = 'conn-row-status idle'; imapSt.textContent = 'Checking…';
    smtpRow.className = 'conn-row'; imapRow.className = 'conn-row';

    // Save cert path and bridge path
    W.certPath   = document.getElementById('wiz-cert-path').value.trim();
    W.bridgePath = document.getElementById('wiz-bridge-path').value.trim();

    async function _wizRunTest() {
      const r = await fetch('/api/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({
          smtpHost: W.smtpHost, smtpPort: W.smtpPort,
          imapHost: W.imapHost, imapPort: W.imapPort,
        }),
      });
      return r.json();
    }

    try {
      let d = await _wizRunTest();

      // If not reachable, attempt to start Bridge then re-test
      if (!d.smtp || !d.imap) {
        smtpSt.textContent = imapSt.textContent = 'Starting Bridge…';
        smtpSt.className = imapSt.className = 'conn-row-status idle';
        btn.innerHTML = '<span class="spinner"></span> Starting Bridge…';

        const startR = await fetch('/api/start-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
          body: '{}',
        });
        const startD = await startR.json();

        if (startD.error) {
          hint.textContent = startD.error;
          hint.style.display = '';
        }

        btn.innerHTML = '<span class="spinner"></span> Re-testing…';
        d = await _wizRunTest();
      }

      var sst = connStatusText(d.smtp, d.smtpAuth);
      var ist = connStatusText(d.imap, d.imapAuth);
      // Auth failed counts as a non-ok row (amber/red), so the wizard doesn't
      // look "all good" while a 454 is happening.
      var smtpOk = d.smtp && (!d.smtpAuth || d.smtpAuth.authenticated !== false);
      var imapOk = d.imap && (!d.imapAuth || d.imapAuth.authenticated !== false);
      smtpSt.textContent = sst.text;
      smtpSt.className   = 'conn-row-status ' + (smtpOk ? 'ok' : 'fail');
      imapSt.textContent = ist.text;
      imapSt.className   = 'conn-row-status ' + (imapOk ? 'ok' : 'fail');
      smtpRow.className  = 'conn-row ' + (smtpOk ? 'ok' : 'fail');
      imapRow.className  = 'conn-row ' + (imapOk ? 'ok' : 'fail');
      // Progression still only requires reachability (credentials may be
      // entered/saved in a later step); auth state is shown but not gating.
      const allOk = d.smtp && d.imap;
      hint.style.display = allOk ? 'none' : '';
      W.bridgeTested = allOk;
      nextBtn.disabled = !allOk;
      if (allOk) nextBtn.classList.add('btn-success');
    } catch(e) {
      smtpSt.textContent = imapSt.textContent = 'Error';
      smtpSt.className = imapSt.className = 'conn-row-status fail';
      hint.style.display = '';
    } finally {
      btn.disabled = false; btn.textContent = 'Test Connection';
    }
  }

  // ── Step 3: Credential save ───────────────────────────────────────────────
  async function wizSaveCreds() {
    const username = document.getElementById('wiz-username').value.trim();
    const password = document.getElementById('wiz-password').value;
    const smtpToken = document.getElementById('wiz-smtp-token').value;
    const debug     = document.getElementById('wiz-debug').checked;

    let valid = true;
    if (!username) {
      setFieldError('wiz-username', 'err-wiz-username', true);
      valid = false;
    }
    if (!password) {
      setFieldError('wiz-password', 'err-wiz-password', true);
      valid = false;
    }
    if (!valid) return;

    const btn = document.getElementById('wiz-save-creds-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Saving…';

    try {
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({
          configResetGeneration: cfg?.configResetGeneration ?? 0,
          connection: {
            username,
            password,
            smtpHost: W.smtpHost, smtpPort: W.smtpPort,
            imapHost: W.imapHost, imapPort: W.imapPort,
            bridgeCertPath:  W.certPath,
            bridgePath:      W.bridgePath || '',
            smtpToken,
            debug,
            autoStartBridge: document.getElementById('wiz-auto-start-bridge')?.checked || false,
          },
        }),
      });
      if (!r.ok) throw new Error(await r.text());
      const result = await r.json().catch(() => null);
      W.username = username;
      W.debug    = debug;
      W.credsSaved = true;
      if (result?.restartRequired === true) {
        toast('Credentials saved. Restart the MCP server before using the updated account.', 'ok');
      }
      wizShowStep(3);
    } catch(e) {
      toast('Could not save credentials: ' + e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = 'Save & Continue →';
    }
  }

  function wizClearError(id) {
    setFieldError(id, 'err-' + id, false);
  }

  function setFieldError(inputId, errId, show) {
    const inp = document.getElementById(inputId);
    const err = document.getElementById(errId);
    if (inp) inp.classList.toggle('invalid', show);
    if (err) err.style.display = show ? 'block' : 'none';
  }

  // ── Step 4: Preset save ───────────────────────────────────────────────────
  async function wizSavePreset() {
    const radio = document.querySelector('input[name="wiz-preset"]:checked');
    const preset = radio ? radio.value : 'read_only';
    W.preset = preset;

    const btn = document.getElementById('wiz-apply-preset-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Applying…';

    try {
      const r = await fetch('/api/preset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({ preset, configResetGeneration: cfg?.configResetGeneration ?? 0 }),
      });
      if (!r.ok) throw new Error('Save failed');
      W.presetSaved = true;
      wizShowStep(4);
    } catch(e) {
      toast('Could not apply preset: ' + e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = 'Apply & Continue →';
    }
  }

  // ── Step 5: Review ────────────────────────────────────────────────────────
  function wizBuildReview() {
    const radio  = document.querySelector('input[name="wiz-preset"]:checked');
    const preset = radio ? radio.value : W.preset;
    const username = document.getElementById('wiz-username')?.value.trim() || W.username || '—';
    const connLabel = W.smtpHost === 'localhost'
      ? 'Proton Bridge (localhost:' + W.smtpPort + ' / ' + W.imapPort + ')'
      : 'Direct (smtp.protonmail.ch:' + W.smtpPort + ')';

    document.getElementById('review-connection').textContent = connLabel;
    document.getElementById('review-account').textContent    = username;
    document.getElementById('review-preset').textContent     = formatPreset(preset);
    document.getElementById('review-storage').textContent    = 'Config file (mode 0600)';
  }

  function formatPreset(p) {
    return { full:'Full Access', read_only:'Read-Only', supervised:'Supervised',
             send_only:'Send-Only', custom:'Custom' }[p] || p;
  }

  // ── Step 5: Final save ────────────────────────────────────────────────────
  async function wizFinalSave() {
    const btn = document.getElementById('wiz-final-save-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      // Config was already saved in steps 3 & 4.
      // Just advance to Done.
      toast('Configuration saved.', 'ok');
      wizShowStep(5);
    } catch(e) {
      toast('Save failed: ' + e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = 'Save Configuration';
    }
  }

  // ── Step 6: Done ──────────────────────────────────────────────────────────
  let wizTransport = 'stdio';
  const installers = ${JSON.stringify(LOCAL_CLIENT_INSTALLERS)};

  function clientEntry(transport) {
    if (transport === 'stdio') {
      return { type: 'stdio', command: 'node', args: [__distIndexPath || '/path/to/mailpouch/dist/index.js'],
        env: { MAILPOUCH_FORCE_STDIO: '1' } };
    }
    const cn = cfg?.connection || {};
    const scheme = cn.remoteTlsCertPath && cn.remoteTlsKeyPath ? 'https' : 'http';
    const raw = cn.remoteHost || '127.0.0.1';
    const host = raw === '0.0.0.0' || raw === '::' ? '127.0.0.1' : raw;
    const address = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host;
    return { type:'http', url:scheme + '://' + address + ':' + (cn.remotePort || 8788) + (cn.remotePath || '/mcp') };
  }

  function selectInstaller(group) {
    document.getElementById(group + '-install').disabled = !get(group + '-installer');
    document.getElementById(group + '-restart').style.display = 'none';
    document.getElementById(group + '-result').textContent = '';
  }

  async function installClient(group, restart) {
    const target = installers.find(app => app.id === get(group + '-installer'));
    if (!target || (restart && !target.restart)) return;
    const result = document.getElementById(group + '-result');
    const button = document.getElementById(group + (restart ? '-restart' : '-install'));
    const transport = group === 'wiz' ? wizTransport : clientTransport;
    button.disabled = true;
    try {
      const r = await fetch('/api/' + (restart ? 'restart-' : 'write-') + target.id, {
        method:'POST', headers:{'Content-Type':'application/json', 'X-CSRF-Token':CSRF},
        body:JSON.stringify({transport}),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) throw new Error(data.error || 'Could not update the app.');
      if (get(group + '-installer') !== target.id) return;
      result.textContent = restart ? 'Restart requested.' :
        'Saved the ' + data.transport + ' configuration to ' + data.configPath + '. ' + (data.warning || 'Reload the app to connect.');
      if (!restart && target.restart) document.getElementById(group + '-restart').style.display = 'inline-flex';
    } catch (err) {
      result.textContent = err.message;
    } finally {
      button.disabled = !get(group + '-installer');
    }
  }

  function wizBuildSnippet() {
    const pre = document.getElementById('done-snippet');
    pre.textContent = JSON.stringify({mcpServers:{mailpouch:clientEntry(wizTransport)}}, null, 2);
    selectInstaller('wiz');
  }

  function wizSetTransport(el) {
    // A stdio entry can't work while a shared daemon is configured — force HTTP.
    if (el && el.value === 'stdio' && ccDaemonMode()) {
      wizTransport = 'http';
      const httpRadio = document.querySelector('input[name="wiz-cc-transport"][value="http"]');
      if (httpRadio) httpRadio.checked = true;
      wizBuildSnippet();
      return;
    }
    if (el && el.value) { wizTransport = el.value; el.checked = true; }
    wizBuildSnippet();
  }

  function wizCopySnippet() {
    copyConfig('done-snippet');
  }

  // ── Connect-a-client (Setup tab) ──────────────────────────────────────────
  let clientTransport = 'stdio';

  // When a shared daemon is configured (remoteMode), a stdio entry would
  // collide with it — so force HTTP and disable the stdio option in the UI.
  function ccDaemonMode() { return !!(cfg && cfg.connection && cfg.connection.remoteMode); }

  function ccApplyDaemonMode() {
    const note = document.getElementById('cc-daemon-note');
    const stdioRadio = document.getElementById('cc-radio-stdio');
    const httpRadio = document.getElementById('cc-radio-http');
    const stdioLabel = document.getElementById('cc-stdio-label');
    const daemon = ccDaemonMode();
    if (note) note.style.display = daemon ? 'block' : 'none';
    if (stdioRadio) stdioRadio.disabled = daemon;
    if (stdioLabel) stdioLabel.style.opacity = daemon ? '0.5' : '1';
    if (daemon) {
      clientTransport = 'http';
      if (httpRadio) httpRadio.checked = true;
      if (stdioRadio) stdioRadio.checked = false;
    }
    ccBuildSnippet();
  }

  function ccBuildSnippet() {
    const pre = document.getElementById('cc-snippet');
    if (!pre) return;
    pre.textContent = JSON.stringify({mcpServers:{mailpouch:clientEntry(clientTransport)}}, null, 2);
    selectInstaller('cc');
  }

  function setClientTransport(el) {
    // Ignore a stdio pick while the shared daemon is on — it can't work.
    if (el && el.value === 'stdio' && ccDaemonMode()) { ccApplyDaemonMode(); return; }
    if (el && el.value) { clientTransport = el.value; el.checked = true; }
    ccBuildSnippet();
  }

  function copyClientSnippet() {
    copyConfig('cc-snippet');
  }

  async function copyConfig(id) {
    const pre = document.getElementById(id);
    if (!pre) return;
    try {
      await navigator.clipboard.writeText(pre.textContent);
      toast('Configuration copied.', 'ok');
    } catch {
      toast('Select the configuration text and copy it manually.', 'err');
    }
  }

  // ── Shutdown server ───────────────────────────────────────────────────────
  function shutdownServer() {
    showConfirm({
      title: 'Stop settings server?',
      body:  'The browser tab will no longer work after this.',
      label: 'Stop server',
      onConfirm: async () => {
        const btn = document.getElementById('shutdown-btn');
        btn.disabled = true;
        btn.textContent = 'Shutting down…';
        try {
          await fetch('/api/shutdown', { method: 'POST', headers: { 'X-CSRF-Token': CSRF } });
        } catch { /* expected — server closes the connection */ }
        btn.textContent = '✓ Stopped';
        toast('Settings server stopped.', 'ok');
        setTimeout(() => { document.body.innerHTML = '<div style="font-family:sans-serif;color:#ccc;background:#0f0e1a;min-height:100vh;display:flex;align-items:center;justify-content:center;font-size:18px">Server stopped. Close this tab.</div>'; }, 1500);
      },
    });
  }

  // ══ SETTINGS TAB LOGIC ════════════════════════════════════════════════════

  function syncIntegrationPanel(c) {
    const panel = document.getElementById('optional-integrations');
    const tier = c.effectiveToolTier || c.toolTier || 'complete';
    if (panel && panel.dataset.tier !== tier) {
      panel.dataset.tier = tier;
      panel.open = tier !== 'core';
    }
  }

  function activeMailbox(c) {
    return c?.accounts?.find(a => a.id === c.activeAccountId) || c?.accounts?.[0] || c?.connection || {};
  }

  function populateMailbox(cn) {
    // Discard old credentials and in-flight verdicts when changing accounts.
    mailboxRevision++;
    set('password', '');
    set('smtp-token', '');
    for (const id of ['test-result', 'status-check-result', 'smtp-check-status', 'imap-check-status']) {
      const el = document.getElementById(id);
      if (el) el.textContent = '';
    }
    const results = document.getElementById('connectivity-results');
    if (results) results.style.display = 'none';
    if (!_tabLoaded.has('setup')) return;
    // Mode buttons supply defaults when clicked. Saved endpoints take precedence here.
    setMode((cn.smtpHost || '').includes('protonmail') ? 'direct' : 'bridge');
    set('username',    cn.username || '');
    set('smtp-host',   cn.smtpHost || 'localhost');
    set('smtp-port',   cn.smtpPort || 1025);
    set('imap-host',   cn.imapHost || 'localhost');
    set('imap-port',   cn.imapPort || 1143);
    set('bridge-cert', cn.bridgeCertPath || '');
    set('bridge-path', cn.bridgePath || '');
    document.getElementById('auto-start-bridge').checked = !!cn.autoStartBridge;
    var insecureEl = document.getElementById('allow-insecure-bridge');
    if (insecureEl) insecureEl.checked = !!cn.allowInsecureBridge;
    // TLS mode select
    var tlsModeEl = document.getElementById('tls-mode');
    if (tlsModeEl) tlsModeEl.value = cn.tlsMode || 'starttls';

    // SMTP token visibility
    updateSmtpTokenVisibility();

    // TLS warning banner
    var tlsWarn = document.getElementById('tls-warning');
    if (tlsWarn) tlsWarn.style.display = (!cn.bridgeCertPath) ? '' : 'none';
  }

  function populateSetup(c) {
    if (!c) return;
    syncIntegrationPanel(c);
    populateMailbox(activeMailbox(c));
    const cn = c.connection || {};
    document.getElementById('debug-mode').checked = !!cn.debug;
    var confirmEl = document.getElementById('require-destructive-confirm');
    if (confirmEl) confirmEl.checked = c.requireDestructiveConfirm !== false;
    var desktopNotifEl = document.getElementById('desktop-notifications');
    if (desktopNotifEl) desktopNotifEl.checked = c.desktopNotificationsEnabled !== false;
    var surfaceSecEl = document.getElementById('surface-security-notifications');
    if (surfaceSecEl) surfaceSecEl.checked = c.surfaceSecurityNotifications === true;
    var autoOpenEl = document.getElementById('auto-open-approval');
    if (autoOpenEl) autoOpenEl.checked = c.autoOpenApprovalWindow !== false;
    set('sl-api-key',        cn.simpleloginApiKey  ? '••••••••' : '');
    set('sl-base-url',       cn.simpleloginBaseUrl || '');
    set('pass-access-token', cn.passAccessToken    ? '••••••••' : '');
    set('pass-cli-path',     cn.passCliPath        || '');
    // A fresh server snapshot supersedes any pending clear selected before a
    // save/reload. Keep the flags scoped to one deliberate save attempt.
    pendingAuxiliarySecretClears = { simpleloginApiKey: false, passAccessToken: false };
    set('settings-port', c.settingsPort || 8766);
    checkPortMismatch();
    const logsTabBtn = document.getElementById('logs-tab-btn'); if (logsTabBtn) logsTabBtn.style.display = cn.debug ? '' : 'none';
    // Credential storage row in status tab
    var credStorageEl = document.getElementById('info-credential-storage');
    if (credStorageEl) {
      credStorageEl.textContent = c.credentialStorage === 'keychain' ? 'OS keychain' : c.credentialStorage === 'encrypted-file' ? 'Encrypted file' : 'Config file (plaintext)';
    }

    // Connect-an-app: reflect daemon mode now that config (remoteMode) is known.
    ccApplyDaemonMode();
  }

  var EYE_OPEN  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_SLASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  function togglePw(inputId) {
    var inp = document.getElementById(inputId);
    if (!inp) return;
    var btn = inp.parentElement && inp.parentElement.querySelector('.eye-btn');
    var show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    if (btn) {
      btn.innerHTML = show ? EYE_SLASH : EYE_OPEN;
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }
  }

  function setMode(mode) {
    const isBridge = mode === 'bridge';
    document.getElementById('mode-bridge').className = 'mode-btn' + (isBridge ? ' active' : '');
    document.getElementById('mode-direct').className = 'mode-btn' + (!isBridge ? ' active' : '');
    document.getElementById('setup-smtp-token-field').style.display = isBridge ? 'none' : '';
    if (isBridge) {
      set('smtp-host', 'localhost'); set('smtp-port', 1025);
      set('imap-host', 'localhost'); set('imap-port', 1143);
    } else {
      set('smtp-host', 'smtp.protonmail.ch'); set('smtp-port', 587);
    }
    updateSmtpTokenVisibility();
  }

  function checkPortMismatch() {
    const val  = parseInt(document.getElementById('settings-port').value, 10);
    const warn = document.getElementById('port-mismatch-warn');
    if (warn) warn.style.display = (!isNaN(val) && val !== RUNNING_PORT) ? '' : 'none';
  }

  function updateSmtpTokenVisibility() {
    var smtpHost = get('smtp-host').trim().toLowerCase();
    var isBridge = (smtpHost === 'localhost' || smtpHost === '127.0.0.1');
    var tokenRow = document.getElementById('smtp-token-row');
    if (tokenRow) tokenRow.style.display = isBridge ? 'none' : '';
  }

  function clearAuxiliarySecret(secret) {
    const fields = {
      simpleloginApiKey: { inputId: 'sl-api-key', label: 'SimpleLogin API key' },
      passAccessToken: { inputId: 'pass-access-token', label: 'Proton Pass access token' },
    };
    const field = fields[secret];
    if (!field) return;
    showConfirm({
      title: 'Clear ' + field.label + '?',
      body: 'This will disable the integration when you save the configuration. It cannot be undone.',
      label: 'Clear on save',
      onConfirm: function() {
        const input = document.getElementById(field.inputId);
        if (input) input.value = '';
        pendingAuxiliarySecretClears[secret] = true;
        toast(field.label + ' will be cleared when you save configuration.', 'warn');
      },
    });
  }

  async function saveSetup() {
    const btn = document.getElementById('save-btn');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      var tlsModeEl = document.getElementById('tls-mode');
      var tlsModeVal = tlsModeEl ? tlsModeEl.value : 'starttls';
      const simpleloginApiKey = get('sl-api-key');
      const passAccessToken = get('pass-access-token');
      const body = {
        configResetGeneration: cfg?.configResetGeneration ?? 0,
        connection: {
          username:       get('username'),
          password:       get('password'),
          smtpHost:       get('smtp-host'),
          smtpPort:       parseInt(get('smtp-port'), 10),
          imapHost:       get('imap-host'),
          imapPort:       parseInt(get('imap-port'), 10),
          smtpToken:      get('smtp-token'),
          bridgeCertPath: get('bridge-cert'),
          bridgePath:       get('bridge-path'),
          tlsMode:          tlsModeVal,
          debug:            document.getElementById('debug-mode').checked,
          autoStartBridge:  document.getElementById('auto-start-bridge').checked,
          allowInsecureBridge: !!(document.getElementById('allow-insecure-bridge') && document.getElementById('allow-insecure-bridge').checked),
          simpleloginApiKey,
          simpleloginBaseUrl: get('sl-base-url'),
          passAccessToken,
          // A redacted/keychain-backed secret reaches the browser as blank.
          // Only send a destructive clear flag after the operator used Clear;
          // typing a replacement cancels that pending clear for this save.
          ...(pendingAuxiliarySecretClears.simpleloginApiKey && !simpleloginApiKey.trim()
            ? { clearSimpleloginApiKey: true } : {}),
          ...(pendingAuxiliarySecretClears.passAccessToken && !passAccessToken.trim()
            ? { clearPassAccessToken: true } : {}),
          passCliPath:        get('pass-cli-path'),
        },
        requireDestructiveConfirm: !!(document.getElementById('require-destructive-confirm') && document.getElementById('require-destructive-confirm').checked),
        desktopNotificationsEnabled: !!(document.getElementById('desktop-notifications') && document.getElementById('desktop-notifications').checked),
        surfaceSecurityNotifications: !!(document.getElementById('surface-security-notifications') && document.getElementById('surface-security-notifications').checked),
        autoOpenApprovalWindow: !!(document.getElementById('auto-open-approval') && document.getElementById('auto-open-approval').checked),
        settingsPort: (function(){ var p = parseInt(get('settings-port'), 10); return isNaN(p) ? 8766 : p; })(),
      };
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      const result = await r.json().catch(() => null);
      toast(result?.restartRequired === true
        ? 'Configuration saved. Restart the MCP server before using the updated account.'
        : 'Configuration saved.', 'ok');
      await refresh();
    } catch(e) {
      toast('Save failed: ' + e.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = 'Save Configuration';
    }
  }

  // ── Bridge executable search ──────────────────────────────────────────────
  async function _doSearchBridge(inputId, hintId, btnId) {
    const btn  = document.getElementById(btnId);
    const hint = document.getElementById(hintId);
    btn.disabled = true; btn.textContent = 'Searching…';
    try {
      const r = await fetch('/api/search-bridge', { headers: { 'X-CSRF-Token': CSRF } });
      const d = await r.json();
      if (d.found) {
        set(inputId, d.path);
        hint.textContent = 'Found: ' + d.path;
        hint.style.color = 'var(--ok, #22c55e)';
      } else {
        set(inputId, '');
        hint.textContent = 'Not found in common locations. Enter the path manually.';
        hint.style.color = 'var(--warn, #f59e0b)';
      }
    } catch(e) {
      hint.textContent = 'Search failed: ' + e.message;
      hint.style.color = 'var(--err, #ef4444)';
    } finally {
      btn.disabled = false; btn.textContent = 'Search';
    }
  }

  function searchBridgePath() {
    return _doSearchBridge('bridge-path', 'bridge-path-hint', 'search-bridge-btn');
  }

  function wizSearchBridgePath() {
    return _doSearchBridge('wiz-bridge-path', 'wiz-bridge-path-hint', 'wiz-search-bridge-btn');
  }

  // ── Bridge TLS cert auto-detect + upload ──────────────────────────────────
  async function detectCertPath(inputId) {
    inputId = inputId || 'bridge-cert';
    const input = document.getElementById(inputId);
    if (!input) return;
    try {
      const r = await fetch('/api/find-bridge-cert', { headers: { 'X-CSRF-Token': CSRF } });
      const d = await r.json();
      if (d.found) {
        input.value = d.path;
        input.dispatchEvent(new Event('change'));
      } else {
        toast('No cert.pem or cert.cer found under your home directory. Click Browse to pick one manually, or export a cert via Bridge → Help → Export TLS Certificate.', 'warn');
      }
    } catch (e) {
      toast('Detection failed: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  function wizDetectCert() { return detectCertPath('wiz-cert-path'); }

  // uploadCert receives the <input type="file"> element directly (not a DOM Event)
  async function uploadCert(el, targetInputId) {
    const file = el.files && el.files[0];
    if (!file) return;
    if (file.size > 256 * 1024) {
      toast('File too large (max 256 KB for a PEM cert).', 'err');
      el.value = '';
      return;
    }
    try {
      const text = await file.text();
      const r = await fetch('/api/upload-bridge-cert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-pem-file', 'X-CSRF-Token': CSRF },
        body: text,
      });
      const d = await r.json();
      if (r.ok && d.path) {
        const input = document.getElementById(targetInputId);
        if (input) {
          input.value = d.path;
          input.dispatchEvent(new Event('change'));
        }
      } else {
        toast('Upload failed: ' + (d.error || ('HTTP ' + r.status)), 'err');
      }
    } catch (e) {
      toast('Upload error: ' + (e && e.message ? e.message : e), 'err');
    } finally {
      el.value = ''; // allow re-picking the same file
    }
  }

  function wizUploadCert(el) { return uploadCert(el, 'wiz-cert-path'); }

  async function testConnections() {
    const btn = document.getElementById('test-btn');
    const res = document.getElementById('test-result');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
    res.textContent = 'Testing…';
    const revision = mailboxRevision;

    async function _runTest() {
      const r = await fetch('/api/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({
          smtpHost: get('smtp-host'), smtpPort: parseInt(get('smtp-port'), 10),
          imapHost: get('imap-host'), imapPort: parseInt(get('imap-port'), 10),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Connection test failed.');
      return data;
    }

    try {
      let data = await _runTest();
      if (revision !== mailboxRevision) return;

      // If not reachable, try to start Bridge then re-test
      if (!data.smtp || !data.imap) {
        res.textContent = 'Bridge not running — starting…';
        res.style.color = 'var(--muted)';
        const startR = await fetch('/api/start-bridge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
          body: '{}',
        });
        const startD = await startR.json();
        if (revision !== mailboxRevision) return;
        if (startD.error) {
          res.textContent = '⚠️ ' + startD.error;
          res.style.color = 'var(--danger)';
          return;
        }
        res.textContent = 'Re-testing…';
        data = await _runTest();
        if (revision !== mailboxRevision) return;
      }

      var ss = connStatusText(data.smtp, data.smtpAuth);
      var iss = connStatusText(data.imap, data.imapAuth);
      res.innerHTML = 'SMTP: ' + escHtml(ss.text) + '<br>IMAP: ' + escHtml(iss.text);
      // Green only when BOTH authenticated; amber if any port-open-but-auth-failed; red if anything unreachable.
      var bothAuthed = data.smtpAuth && data.imapAuth && data.smtpAuth.authenticated === true && data.imapAuth.authenticated === true;
      var anyUnreachable = !data.smtp || !data.imap;
      res.style.color = bothAuthed ? 'var(--success)' : (anyUnreachable ? 'var(--danger)' : 'var(--warning, #b26a00)');
    } catch(e) {
      if (revision !== mailboxRevision) return;
      res.textContent = 'Error: ' + e.message;
      res.style.color = 'var(--danger)';
    } finally {
      btn.disabled = false; btn.textContent = 'Test Connections';
    }
  }

  // ── Permissions tab ───────────────────────────────────────────────────────
  function buildCategoryUI() {
    const container = document.getElementById('categories');
    if (!container) return;
    for (const [catKey, cat] of Object.entries(CATEGORIES)) {
      const el = document.createElement('div');
      el.className = 'category';
      el.dataset.category = catKey;
      el.innerHTML =
        '<div class="category-head">' +
          '<button type="button" class="category-header" data-action="toggleCategory" aria-expanded="false" aria-controls="body-' + escHtml(catKey) + '">' +
            '<span class="caret" aria-hidden="true">▶</span>' +
            '<span class="category-info">' +
              '<span class="name">' + escHtml(cat.label) + '</span>' +
              '<span class="desc">' + escHtml(cat.description) + '</span>' +
            '</span>' +
            '<span class="risk-badge risk-' + escHtml(cat.risk) + '">' + escHtml(cat.risk) + '</span>' +
          '</button>' +
          '<label class="toggle-wrap">' +
            '<span class="toggle"><input type="checkbox" id="cat-' + escHtml(catKey) + '" ' +
              'aria-label="Enable all visible tools in ' + escHtml(cat.label) + '" data-change="toggleCategoryAll" data-cat="' + escHtml(catKey) + '"><span class="slider"></span></span>' +
            '<span style="font-size:12px;color:var(--muted)">All</span>' +
          '</label>' +
        '</div>' +
        '<div class="category-body" id="body-' + escHtml(catKey) + '">' +
          cat.tools.map(t => toolRow(t)).join('') +
        '</div>';
      container.appendChild(el);
    }
  }

  function toolRow(tool) {
    const label = tool.replace(/_/g,'  ').replace(/\\b\\w/g, c => c.toUpperCase());
    return '<div class="tool-row" data-tool="' + escHtml(tool) + '">' +
      '<span class="tool-name">' + escHtml(tool) + '</span>' +
      '<span style="font-size:12px;color:var(--muted);flex:1">' + escHtml(label) + '</span>' +
      '<div class="rate-wrap">' +
        '<label>Limit</label>' +
        '<input class="rate-input" type="number" min="1" max="9999" placeholder="∞" ' +
          'id="rate-' + escHtml(tool) + '" title="Max calls per window (blank = unlimited)">' +
        '<select class="rate-window" id="rate-window-' + escHtml(tool) + '" title="Rate limit time window">' +
          '<option value="second">/sec</option>' +
          '<option value="minute">/min</option>' +
          '<option value="hour" selected>/hr</option>' +
          '<option value="day">/day</option>' +
        '</select>' +
      '</div>' +
      '<label class="toggle-wrap">' +
        '<span class="toggle"><input type="checkbox" id="tool-' + escHtml(tool) + '" ' +
          'aria-label="Enable ' + escHtml(tool) + '" data-change="onToolToggle" data-tool="' + escHtml(tool) + '"><span class="slider"></span></span>' +
      '</label>' +
    '</div>';
  }

  function selectedTier() {
    return document.querySelector('input[name="toolTier"]:checked')?.value || 'complete';
  }

  function previewTier() {
    const tier = selectedTier();
    const tools = TIER_TOOLS[tier];
    const basic = {
      drafts: 'Save a draft', folders: 'List folders', actions: 'Mark messages as read or unread and add stars',
      system: 'Check the connection and server version or sync mail',
    };
    for (const group of document.querySelectorAll('#categories [data-category]')) {
      const key = group.dataset.category;
      const cat = CATEGORIES[key];
      const description = tier === 'core' && basic[key] ||
        (key === 'folders' && tier === 'extended' && 'List, create, sync and rename folders') || cat.description;
      const title = tier === 'core' && ({ drafts:'Drafts', folders:'Folders' })[key];
      group.querySelector('.name').textContent = title || cat.label;
      group.querySelector('.desc').textContent = description;
      for (const row of group.querySelectorAll('.tool-row')) row.hidden = !tools.includes(row.dataset.tool);
      group.hidden = !cat.tools.some(tool => tools.includes(tool));
      document.getElementById('cat-' + key).setAttribute('aria-label', 'Enable all visible tools in ' + (title || cat.label));
      updateCategoryToggle(key);
    }
    const summary = {
      core: 'Basic email. Read, search, send, save drafts, mark messages and check the connection.',
      extended: 'Adds archiving, bulk actions, scheduling, analytics, advanced search, SimpleLogin and Proton Pass. Deletion and server controls stay off.',
      complete: 'Adds deletion, moves to Trash, and Bridge and server controls.',
    };
    const changed = tier !== (cfg?.toolTier || 'complete');
    document.getElementById('tier-description').textContent = summary[tier] + ' Up to ' + tools.length + ' tools.';
    document.getElementById('tier-save').disabled = !changed;
    const override = cfg?.toolTierOverride;
    document.getElementById('tier-feedback').textContent = (changed ? 'Preview only. Save to apply this tier.' : 'Saved tier · ' + TIER_NAMES[tier]) +
      (override ? ' The MAILPOUCH_TIER launch setting forces ' + TIER_NAMES[override] + ' for this process.' : '');
  }

  async function saveTier() {
    const save = document.getElementById('tier-save');
    const feedback = document.getElementById('tier-feedback');
    const tier = selectedTier();
    save.disabled = true;
    try {
      const response = await fetch('/api/config', {
        method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':CSRF},
        body:JSON.stringify({ toolTier:tier, configResetGeneration: cfg?.configResetGeneration ?? 0 }),
      });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not save the tier.');
      const check = await fetch('/api/config');
      const saved = await check.json();
      if (!check.ok || saved.toolTier !== tier) throw new Error('Could not verify the saved tier. Refresh settings and retry.');
      // Leave any unsaved permission edits intact.
      cfg.toolTier = tier;
      cfg.toolTierOverride = saved.toolTierOverride;
      cfg.effectiveToolTier = saved.effectiveToolTier;
      syncIntegrationPanel(cfg);
      previewTier();
      if (!saved.toolTierOverride && selectedTier() === tier) {
        feedback.textContent = TIER_NAMES[tier] + ' saved. Refresh tools in your AI client if it keeps a cached list.';
      }
    } catch (err) {
      save.disabled = false;
      feedback.textContent = err.message;
    }
  }

  function populatePermissions(c) {
    if (!c) return;
    for (const input of document.querySelectorAll('input[name="toolTier"]')) {
      input.checked = input.value === (c.toolTier || 'complete');
    }
    previewTier();
    const perms = c.permissions || {};
    const tools = perms.tools || {};
    document.querySelectorAll('.preset-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.preset === perms.preset);
    });
    if (perms.preset === 'custom') {
      document.getElementById('custom-preset-btn').style.display = '';
    }
    for (const tool of ALL_TOOLS) {
      const perm  = tools[tool] || { enabled: true, rateLimit: null };
      const cbEl  = document.getElementById('tool-' + tool);
      const rateEl= document.getElementById('rate-' + tool);
      const winEl = document.getElementById('rate-window-' + tool);
      if (cbEl)   { cbEl.checked = perm.enabled !== false; toolEnabled[tool] = cbEl.checked; }
      if (rateEl) { rateEl.value = perm.rateLimit != null ? perm.rateLimit : ''; rateEl.disabled = !perm.enabled; toolRate[tool] = perm.rateLimit; }
      if (winEl)  { winEl.value = perm.rateLimitWindow || 'hour'; winEl.disabled = !perm.enabled; }
    }
    for (const catKey of Object.keys(CATEGORIES)) { updateCategoryToggle(catKey); }
  }

  function onToolToggle(tool, enabled) {
    toolEnabled[tool] = enabled;
    const rateEl = document.getElementById('rate-' + tool);
    const winEl  = document.getElementById('rate-window-' + tool);
    if (rateEl) rateEl.disabled = !enabled;
    if (winEl)  winEl.disabled  = !enabled;
    for (const [catKey, cat] of Object.entries(CATEGORIES)) {
      if (cat.tools.includes(tool)) { updateCategoryToggle(catKey); break; }
    }
    markCustomPreset();
  }

  function toggleCategoryAll(catKey, checked) {
    for (const tool of visibleCategoryTools(catKey)) {
      document.getElementById('tool-' + tool).checked = checked;
      toolEnabled[tool] = checked;
      document.getElementById('rate-' + tool).disabled = !checked;
      document.getElementById('rate-window-' + tool).disabled = !checked;
    }
    updateCategoryToggle(catKey);
    markCustomPreset();
  }

  function toggleCategory(header) {
    const open = header.classList.toggle('open');
    header.setAttribute('aria-expanded', String(open));
    document.getElementById(header.getAttribute('aria-controls')).classList.toggle('open', open);
  }

  function visibleCategoryTools(catKey) {
    const tools = TIER_TOOLS[selectedTier()];
    return CATEGORIES[catKey].tools.filter(tool => tools.includes(tool));
  }

  function updateCategoryToggle(catKey) {
    const visible = visibleCategoryTools(catKey);
    const enabled = visible.filter(tool => document.getElementById('tool-' + tool)?.checked);
    const catEl = document.getElementById('cat-' + catKey);
    if (catEl) {
      catEl.checked = enabled.length > 0 && enabled.length === visible.length;
      catEl.indeterminate = enabled.length > 0 && enabled.length < visible.length;
    }
  }

  function captureToolState() {
    const snap = {};
    for (const tool of ALL_TOOLS) {
      const cbEl  = document.getElementById('tool-' + tool);
      const rateEl= document.getElementById('rate-' + tool);
      const winEl = document.getElementById('rate-window-' + tool);
      const rateVal = rateEl && rateEl.value.trim() !== '' ? parseInt(rateEl.value, 10) : null;
      snap[tool] = {
        enabled:         cbEl ? cbEl.checked : true,
        rateLimit:       rateVal && rateVal > 0 ? rateVal : null,
        rateLimitWindow: winEl ? winEl.value : 'hour',
      };
    }
    return snap;
  }

  function restoreCustom() {
    if (!customSnapshot) return;
    for (const tool of ALL_TOOLS) {
      const perm  = customSnapshot[tool] || { enabled: true, rateLimit: null, rateLimitWindow: 'hour' };
      const cbEl  = document.getElementById('tool-' + tool);
      const rateEl= document.getElementById('rate-' + tool);
      const winEl = document.getElementById('rate-window-' + tool);
      if (cbEl)   { cbEl.checked = perm.enabled !== false; toolEnabled[tool] = cbEl.checked; }
      if (rateEl) { rateEl.value = perm.rateLimit != null ? perm.rateLimit : ''; rateEl.disabled = !perm.enabled; toolRate[tool] = perm.rateLimit; }
      if (winEl)  { winEl.value = perm.rateLimitWindow || 'hour'; winEl.disabled = !perm.enabled; }
    }
    for (const catKey of Object.keys(CATEGORIES)) { updateCategoryToggle(catKey); }
    markCustomPreset();
  }

  async function applyPreset(preset) {
    if (cfg && cfg.permissions && cfg.permissions.preset === 'custom') {
      customSnapshot = captureToolState();
    }
    const r = await fetch('/api/preset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
      body: JSON.stringify({ preset, configResetGeneration: cfg?.configResetGeneration ?? 0 }),
    });
    if (!r.ok) { toast('Failed to apply preset', 'err'); return; }
    await refresh();
    const customBtn = document.getElementById('custom-preset-btn');
    if (customSnapshot) {
      customBtn.style.display = '';
      customBtn.classList.remove('active');
    } else {
      customBtn.style.display = 'none';
    }
    toast('Preset "' + preset + '" applied.', 'ok');
  }

  function markCustomPreset() {
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
    const btn = document.getElementById('custom-preset-btn');
    btn.style.display = ''; btn.classList.add('active');
  }

  async function savePermissions() {
    const tools = {};
    for (const tool of ALL_TOOLS) {
      const cbEl  = document.getElementById('tool-' + tool);
      const rateEl= document.getElementById('rate-' + tool);
      const winEl = document.getElementById('rate-window-' + tool);
      const enabled  = cbEl ? cbEl.checked : true;
      const rateVal  = rateEl && rateEl.value.trim() !== '' ? parseInt(rateEl.value, 10) : null;
      const rateLimit = rateVal && rateVal > 0 ? rateVal : null;
      const rateLimitWindow = winEl ? winEl.value : 'hour';
      const saved = cfg.permissions.tools[tool];
      if (!saved || saved.enabled !== enabled || saved.rateLimit !== rateLimit ||
        (rateLimit && (saved.rateLimitWindow || 'hour') !== rateLimitWindow)) {
        tools[tool] = { enabled, rateLimit, ...(rateLimit ? { rateLimitWindow } : {}) };
      }
    }
    let preset = 'custom';
    document.querySelectorAll('.preset-btn').forEach(b => {
      if (b.classList.contains('active') && b.dataset.preset !== 'custom') preset = b.dataset.preset;
    });
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
      body: JSON.stringify({
        configResetGeneration: cfg?.configResetGeneration ?? 0,
        ...(selectedTier() !== (cfg.toolTier || 'complete') ? { toolTier:selectedTier() } : {}),
        ...(Object.keys(tools).length || preset !== cfg.permissions.preset ? { permissions:{ preset, tools } } : {}),
      }),
    });
    if (r.ok) { toast('Permissions saved. Refresh tools in clients that cache the list.', 'ok'); await refresh(); }
    else       { toast('Save failed.', 'err'); }
  }

  // ── Status tab ────────────────────────────────────────────────────────────
  function populateStatus(c) {
    if (!c) return;
    const perms = c.permissions || {};
    const tools = perms.tools || {};
    document.getElementById('info-config-exists').textContent = 'Yes';
    document.getElementById('info-preset').textContent = perms.preset || '—';
    const tier = c.effectiveToolTier || c.toolTier || 'complete';
    document.getElementById('info-tier').textContent = TIER_NAMES[tier] + (c.toolTierOverride ? ' (MAILPOUCH_TIER)' : '');
    const disabled = TIER_TOOLS[tier].filter(t => tools[t] && !tools[t].enabled);
    document.getElementById('info-disabled').textContent = disabled.length ? disabled.join(', ') : 'None';
    const limited = TIER_TOOLS[tier].filter(t => tools[t]?.enabled && tools[t].rateLimit != null);
    document.getElementById('info-rate-limited').textContent =
      limited.length ? limited.map(t => {
        const w = tools[t].rateLimitWindow || 'hour';
        const wLabel = w === 'second' ? 'sec' : w === 'minute' ? 'min' : w === 'day' ? 'day' : 'hr';
        return t + ' (' + tools[t].rateLimit + '/' + wLabel + ')';
      }).join(', ') : 'None';
    var credStorageEl = document.getElementById('info-credential-storage');
    if (credStorageEl) {
      credStorageEl.textContent = c.credentialStorage === 'keychain' ? 'OS keychain' : c.credentialStorage === 'encrypted-file' ? 'Encrypted file' : 'Config file (plaintext)';
    }
    buildClientSnippet(c.connection || {});
  }

  function buildClientSnippet(cn) {
    const entry = clientEntry(cn.remoteMode ? 'http' : 'stdio');
    document.getElementById('client-snippet').textContent = JSON.stringify({mailpouch:entry}, null, 2);
  }

  function copySnippet() {
    copyConfig('client-snippet');
  }

  // ══ UPDATES ═══════════════════════════════════════════════════════════════

  // Seed installed version immediately from injected constant
  document.getElementById('update-current') && (document.getElementById('update-current').textContent = PKG_VERSION);

  async function checkForUpdates() {
    const btn    = document.getElementById('check-update-btn');
    const status = document.getElementById('update-status');
    const installBtn = document.getElementById('install-update-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Checking…';
    status.textContent = 'Checking npm registry…';
    status.style.color = 'var(--muted)';
    installBtn.style.display = 'none';
    try {
      const r = await fetch('/api/check-update');
      const d = await r.json();
      if (d.error) {
        status.textContent = '⚠️ ' + d.error;
        status.style.color = 'var(--danger)';
        return;
      }
      document.getElementById('update-current').textContent = d.current;
      document.getElementById('update-latest').textContent  = d.latest;
      if (d.updateAvailable) {
        status.textContent = '🆕 Update available!';
        status.style.color = 'var(--success, #22c55e)';
        installBtn.style.display = '';
      } else {
        status.textContent = '✅ Up to date';
        status.style.color = 'var(--success, #22c55e)';
      }
    } catch(e) {
      status.textContent = '⚠️ Check failed: ' + e.message;
      status.style.color = 'var(--danger)';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check for Updates';
    }
  }

  async function installUpdate() {
    const installBtn   = document.getElementById('install-update-btn');
    const actionStatus = document.getElementById('update-action-status');
    const output       = document.getElementById('update-output');
    installBtn.disabled = true;
    installBtn.innerHTML = '<span class="spinner"></span> Installing…';
    actionStatus.textContent = 'Running npm install -g …';
    actionStatus.style.color = 'var(--muted)';
    output.style.display = 'none';
    output.textContent  = '';
    try {
      const r = await fetch('/api/install-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: '{}',
      });
      const d = await r.json();
      output.textContent  = d.output || d.error || '';
      output.style.display = '';
      if (d.ok) {
        installBtn.style.display = 'none';
        if (d.restarting) {
          actionStatus.textContent = '✅ Update installed — server is restarting…';
          actionStatus.style.color = 'var(--success, #22c55e)';
          var _pollAttempts = 0;
          var _poll = setInterval(function() {
            _pollAttempts++;
            fetch('/api/status').then(function() {
              clearInterval(_poll);
              window.location.reload();
            }).catch(function() {
              if (_pollAttempts >= 15) {
                clearInterval(_poll);
                actionStatus.textContent = '✅ Update installed — reload this page once the server restarts.';
              }
            });
          }, 2000);
        } else {
          actionStatus.textContent = '✅ Update installed. Restart the MCP server to use the new version.';
          actionStatus.style.color = 'var(--success, #22c55e)';
          await checkForUpdates();
        }
      } else {
        actionStatus.textContent = '❌ Install failed — see output below.';
        actionStatus.style.color = 'var(--danger)';
        installBtn.disabled = false;
        installBtn.textContent = 'Retry Install';
      }
    } catch(e) {
      actionStatus.textContent = '❌ ' + e.message;
      actionStatus.style.color = 'var(--danger)';
      installBtn.disabled = false;
      installBtn.textContent = 'Retry Install';
    }
  }

  // Auto-check for updates when the Status tab is first opened
  (function() {
    let checked = false;
    const observer = new MutationObserver(() => {
      const statusSection = document.getElementById('status');
      if (!checked && statusSection && statusSection.style.display !== 'none' && statusSection.offsetParent !== null) {
        checked = true;
        checkForUpdates();
      }
    });
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['style', 'class'] });
  })();

  // ══ LOGS TAB ══════════════════════════════════════════════════════════════

  const LOG = {
    page: 1,
    pages: 1,
    total: 0,
    following: false,
    pollTimer: null,
  };

  function logInit() {
    logGoLast();
  }

  async function logFetch(page) {
    try {
      const r    = await fetch('/api/logs?page=' + page);
      const data = await r.json();
      LOG.page  = data.page;
      LOG.pages = data.pages;
      LOG.total = data.total;
      logRender(data.lines);
      logUpdateToolbar();
    } catch(e) {
      const outEl = document.getElementById('log-output'); if (outEl) outEl.textContent = 'Error loading logs: ' + (e && e.message ? e.message : String(e));
    }
  }

  function logRender(lines) {
    const out = document.getElementById('log-output');
    if (!out) return;
    if (lines.length === 0) { out.textContent = '(no log entries on this page)'; return; }
    out.innerHTML = lines.map(function(l) {
      const ts  = l.timestamp ? new Date(l.timestamp).toLocaleTimeString() : '';
      const lvl = (l.level || 'info').toUpperCase().padEnd(5);
      const ctx = (l.context || '').padEnd(12);
      const msg = escHtml(l.message || '');
      const cls = l.level === 'error' ? 'color:#f87171' :
                  l.level === 'warn'  ? 'color:#fbbf24' :
                  l.level === 'debug' ? 'color:#94a3b8' : 'color:var(--text)';
      return '<span style="' + cls + '">' +
        '<span style="color:var(--muted)">' + escHtml(ts) + ' </span>' +
        '<b>' + escHtml(lvl) + '</b> ' +
        '<span style="color:var(--muted)">[' + escHtml(ctx.trim()) + ']</span> ' +
        msg + '</span>';
    }).join('\\n');
    if (LOG.following) out.scrollTop = out.scrollHeight;
  }

  function logUpdateToolbar() {
    const info = document.getElementById('log-page-info');
    if (info) info.textContent = 'Page ' + LOG.page + ' of ' + LOG.pages + '  (' + LOG.total + ' lines)';
    const btnFirst = document.getElementById('log-btn-first'); if (btnFirst) btnFirst.disabled = LOG.page <= 1;
    const btnPrev  = document.getElementById('log-btn-prev');  if (btnPrev)  btnPrev.disabled  = LOG.page <= 1;
    const btnNext  = document.getElementById('log-btn-next');  if (btnNext)  btnNext.disabled  = LOG.page >= LOG.pages;
    const btnLast  = document.getElementById('log-btn-last');  if (btnLast)  btnLast.disabled  = LOG.page >= LOG.pages;
    const followBtn = document.getElementById('log-btn-follow');
    if (followBtn) { followBtn.textContent = LOG.following ? 'Following ●' : 'Follow ○'; followBtn.style.color = LOG.following ? 'var(--success)' : ''; }
  }

  function logStartFollow() {
    if (LOG.pollTimer) return;
    LOG.following = true;
    LOG.pollTimer = setInterval(async () => {
      const logsSection = document.getElementById('logs'); if (!logsSection || !logsSection.classList.contains('active')) return;
      await logFetch(LOG.pages);
    }, 2000);
    logUpdateToolbar();
  }

  function logStopFollow() {
    LOG.following = false;
    if (LOG.pollTimer) { clearInterval(LOG.pollTimer); LOG.pollTimer = null; }
    logUpdateToolbar();
  }

  function logGoFirst() { logStopFollow(); logFetch(1); }
  function logGoPrev()  { logStopFollow(); logFetch(Math.max(1, LOG.page - 1)); }
  function logGoNext()  { logStopFollow(); logFetch(Math.min(LOG.pages, LOG.page + 1)); }
  async function logGoLast() {
    await logFetch(9999);
    logStartFollow();
  }
  function logToggleFollow() {
    if (LOG.following) { logStopFollow(); } else { logGoLast(); }
  }
  function logClear() {
    showConfirm({
      title: 'Clear log file?',
      body:  'All log entries will be permanently deleted.',
      label: 'Clear',
      onConfirm: async () => {
        await fetch('/api/logs/clear', { method: 'POST', headers: { 'X-CSRF-Token': CSRF } });
        LOG.page = 1; LOG.pages = 1; LOG.total = 0;
        logFetch(1);
      },
    });
  }

  // ── Response Limits ───────────────────────────────────────────────────────
  const RL_DEFAULTS = { maxResponseBytes: 921600, maxEmailBodyChars: 500000, maxEmailListResults: 50, maxAttachmentBytes: 600000, warnOnLargeResponse: true };

  function populateResponseLimits(c) {
    const rl = (c && c.responseLimits) || RL_DEFAULTS;
    document.getElementById('rl-max-response').value = Math.round((rl.maxResponseBytes || RL_DEFAULTS.maxResponseBytes) / 1024);
    document.getElementById('rl-max-body').value     = rl.maxEmailBodyChars  || RL_DEFAULTS.maxEmailBodyChars;
    document.getElementById('rl-max-list').value      = rl.maxEmailListResults || RL_DEFAULTS.maxEmailListResults;
    document.getElementById('rl-max-attach').value    = Math.round((rl.maxAttachmentBytes || RL_DEFAULTS.maxAttachmentBytes) / 1024);
    document.getElementById('rl-warn-large').checked  = rl.warnOnLargeResponse !== false;
  }

  function gatherResponseLimits() {
    return {
      maxResponseBytes:    parseInt(document.getElementById('rl-max-response').value, 10) * 1024,
      maxEmailBodyChars:   parseInt(document.getElementById('rl-max-body').value, 10),
      maxEmailListResults: parseInt(document.getElementById('rl-max-list').value, 10),
      maxAttachmentBytes:  parseInt(document.getElementById('rl-max-attach').value, 10) * 1024,
      warnOnLargeResponse: document.getElementById('rl-warn-large').checked,
    };
  }

  function rlResetDefaults() {
    populateResponseLimits({ responseLimits: RL_DEFAULTS });
    document.getElementById('rl-status').textContent = 'Reset to defaults (not saved yet).';
  }

  async function rlSave() {
    const statusEl = document.getElementById('rl-status');
    statusEl.textContent = 'Saving…';
    try {
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({
          configResetGeneration: cfg?.configResetGeneration ?? 0,
          responseLimits: gatherResponseLimits(),
        }),
      });
      if (r.ok) {
        statusEl.textContent = 'Saved. Changes take effect within 15 seconds.';
        statusEl.style.color = 'var(--success)';
      } else {
        const err = await r.json();
        statusEl.textContent = 'Error: ' + (err.error || 'Unknown');
        statusEl.style.color = 'var(--danger)';
      }
    } catch(e) {
      statusEl.textContent = 'Network error.';
      statusEl.style.color = 'var(--danger)';
    }
  }

  // Map a (reachable, auth) pair to a label + color. Crucially, a port that is
  // open but failing auth (e.g. a 454) is shown as a WARNING, never green —
  // "reachable" alone never implies a working connection.
  function connStatusText(reachable, auth) {
    if (!reachable) return { text: '❌ Unreachable', color: 'var(--danger)' };
    if (auth && auth.authenticated === true) return { text: '✅ Connected', color: 'var(--success)' };
    if (auth && auth.authenticated === false) return { text: '⚠ Port open · auth failed' + (auth.error ? ' (' + auth.error + ')' : ''), color: 'var(--warning, #b26a00)' };
    return { text: '◐ Port open · auth not tested' + (auth?.error ? ' (' + auth.error + ')' : ''), color: 'var(--muted)' };
  }

  async function runStatusCheck() {
    const btn     = document.getElementById('status-check-btn');
    const res     = document.getElementById('status-check-result');
    const results = document.getElementById('connectivity-results');
    btn.disabled = true; btn.innerHTML = '<span class="spinner-dark"></span>';
    res.textContent = 'Checking…'; results.style.display = 'none';
    const revision = mailboxRevision;
    try {
      const c = activeMailbox(cfg);
      const r = await fetch('/api/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({
          smtpHost: c.smtpHost || 'localhost', smtpPort: c.smtpPort || 1025,
          imapHost: c.imapHost || 'localhost', imapPort: c.imapPort || 1143,
        }),
      });
      const data = await r.json();
      if (revision !== mailboxRevision) return;
      if (!r.ok) throw new Error(data.error || 'Connection test failed.');
      var ss = connStatusText(data.smtp, data.smtpAuth);
      var iss = connStatusText(data.imap, data.imapAuth);
      document.getElementById('smtp-check-status').textContent = ss.text;
      document.getElementById('smtp-check-status').style.color = ss.color;
      document.getElementById('imap-check-status').textContent = iss.text;
      document.getElementById('imap-check-status').style.color = iss.color;
      results.style.display = ''; res.textContent = '';
    } catch(e) {
      if (revision !== mailboxRevision) return;
      res.textContent = 'Error: ' + e.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Check Now';
    }
  }

  function resetConfig() {
    showConfirm({
      title: 'Reset to defaults?',
      body:  'Current settings will be permanently lost.',
      label: 'Reset',
      onConfirm: async () => {
        const r = await fetch('/api/reset', { method: 'POST', headers: { 'X-CSRF-Token': CSRF } });
        let result = null;
        try { result = await r.json(); } catch {}
        if (r.ok) {
          const manualKeychainCleanupRequired = result?.manualKeychainCleanupRequired === true
            || result?.credentialsCleared === false;
          const message = manualKeychainCleanupRequired
            ? 'Settings reset, but some OS-keychain credentials could not be removed. Delete them manually before restarting; live credential hydration is disabled.'
            : result?.restartRequired === true
              ? 'Settings reset. Restart the MCP server before new calls use the defaults.'
              : 'Settings reset. Live services now use the defaults.';
          toast(message, manualKeychainCleanupRequired ? 'warn' : 'ok');
          await refresh();
        } else {
          toast(result?.error || 'Reset failed.', 'err');
        }
      },
    });
  }

  // ── Escalation management ─────────────────────────────────────────────────
  async function loadEscalations() {
    try {
      const r = await fetch('/api/escalations', { headers: { 'X-CSRF-Token': CSRF } });
      const data = await r.json();
      renderEscalations(data.pending || []);
    } catch {}
  }

  async function loadAuditLog() {
    try {
      const r = await fetch('/api/audit', { headers: { 'X-CSRF-Token': CSRF } });
      const data = await r.json();
      renderAuditLog(data.entries || []);
    } catch {}
  }

  function renderEscalations(list) {
    const banner = document.getElementById('escalation-banner');
    const cards  = document.getElementById('escalation-cards');
    if (!list.length) { banner.style.display = 'none'; cards.innerHTML = ''; return; }
    banner.style.display = '';
    cards.innerHTML = list.map(e => {
      const newTools = e.newTools || [];
      const scope = e.requestedByClientId && e.requestedByClientId !== 'stdio'
        ? 'Only for ' + (e.requestedByClientName || 'agent') + ' (' + e.requestedByClientId + '). Existing blocks and limits stay in place.'
        : 'Changes global permissions for every agent following defaults.';
      const toolHtml = newTools.length
        ? '<div class="tool-chips">' + newTools.map(t => '<span class="tool-chip-new">' + escHtml(t) + '</span>').join('') + '</div>'
        : '<span style="color:var(--muted);font-size:12px">Rate-limit relaxation only — no new tool types.</span>';
      const riskClass = { read_only:'safe', send_only:'moderate', supervised:'moderate', full:'high' }[e.targetPreset] || 'moderate';
      return '<div class="escalation-card-body">' +
        '<p><strong>' + escHtml(scope) + '</strong></p>' +
        '<div class="escalation-meta">Challenge ID: <code>' + escHtml(e.id) + '</code> &nbsp;·&nbsp; ' +
        'Requested: ' + new Date(e.requestedAt).toLocaleString() + '</div>' +
        '<div class="escalation-field"><label>Agent\\'s reason</label>' +
          '<div class="escalation-reason">' + escHtml(e.reason) + '</div></div>' +
        '<div class="escalation-field"><label>Privilege change</label>' +
          '<div class="escalation-preset-row">' +
            '<span class="preset-badge safe">' + escHtml(e.currentPreset) + '</span>' +
            '<span style="color:var(--muted)">→</span>' +
            '<span class="preset-badge ' + escHtml(riskClass) + '">' + escHtml(e.targetPreset) + '</span>' +
          '</div></div>' +
        '<div class="escalation-field"><label>New tools (' + newTools.length + ')</label>' + toolHtml + '</div>' +
        '<div class="escalation-confirm-wrap">' +
          '<label>Type APPROVE to enable the button</label>' +
          '<input class="escalation-confirm-input" type="text" id="conf-' + escHtml(e.id) + '" ' +
            'placeholder="APPROVE" autocomplete="off" spellcheck="false" ' +
            'data-input="confirmInput" data-id="' + escHtml(e.id) + '">' +
        '</div>' +
        '<div class="escalation-actions">' +
          '<button class="btn btn-deny" data-action="denyEscalation" data-id="' + escHtml(e.id) + '">✗ Deny</button>' +
          '<button class="btn btn-approve" id="approve-' + escHtml(e.id) + '" disabled ' +
            'data-action="approveEscalation" data-id="' + escHtml(e.id) + '">✓ Approve</button>' +
          '<span class="escalation-countdown" id="cd-' + escHtml(e.id) + '">' +
            formatCountdown(e.expiresAt) + '</span>' +
        '</div></div>';
    }).join('<hr style="border-color:var(--border);margin:0">');
    for (const e of list) { startCountdown(e.id, e.expiresAt); }
  }

  function renderAuditLog(entries) {
    const tbody = document.getElementById('audit-log-body');
    if (!tbody) return;
    if (!entries.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted);padding:12px 10px">No escalation events recorded yet.</td></tr>';
      return;
    }
    tbody.innerHTML = entries.map(e => {
      const cls = ['requested','approved','denied','expired'].includes(e.event) ? 'audit-event-' + e.event : 'audit-event-other';
      return '<tr>' +
        '<td>' + new Date(e.time).toLocaleString() + '</td>' +
        '<td class="' + cls + '">' + escHtml(e.event) + '</td>' +
        '<td>' + escHtml(e.fromPreset) + '</td>' +
        '<td>' + escHtml(e.toPreset) + '</td>' +
        '<td>' + escHtml(e.via || '—') + '</td>' +
        '<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" ' +
          'title="' + escHtml(e.reason || '') + '">' + escHtml((e.reason || '—').slice(0,60)) + '</td>' +
      '</tr>';
    }).join('');
  }

  function formatCountdown(expiresAt) {
    const secs = Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000));
    return 'Expires in ' + Math.floor(secs/60) + ':' + String(secs%60).padStart(2,'0');
  }

  const countdownIntervals = {};
  function startCountdown(id, expiresAt) {
    if (countdownIntervals[id]) clearInterval(countdownIntervals[id]);
    countdownIntervals[id] = setInterval(() => {
      const el = document.getElementById('cd-' + id);
      if (!el) { clearInterval(countdownIntervals[id]); return; }
      const secs = Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000));
      el.textContent = 'Expires in ' + Math.floor(secs/60) + ':' + String(secs%60).padStart(2,'0');
      el.classList.toggle('urgent', secs < 60);
      if (secs === 0) { clearInterval(countdownIntervals[id]); loadEscalations(); }
    }, 1000);
  }

  function onConfirmInput(id) {
    const input = document.getElementById('conf-' + id);
    const btn   = document.getElementById('approve-' + id);
    if (input && btn) btn.disabled = input.value !== 'APPROVE';
  }

  async function approveEscalation(id) {
    const input = document.getElementById('conf-' + id);
    if (!input || input.value !== 'APPROVE') return;
    try {
      const r = await fetch('/api/escalations/' + id + '/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF },
        body: JSON.stringify({ confirm: 'APPROVE' }),
      });
      const d = await r.json();
      if (r.ok) {
        toast(d.clientId ? 'Tools approved for this agent only.' : 'Global preset changed to ' + d.preset + '.', 'ok');
        await loadEscalations(); await loadAuditLog(); await refresh();
      } else {
        toast('Error: ' + (d.error || 'Unknown error'), 'err');
      }
    } catch(e) {
      toast('Network error: ' + e.message, 'err');
    }
  }

  async function denyEscalation(id) {
    try {
      const r = await fetch('/api/escalations/' + id + '/deny', {
        method: 'POST', headers: { 'X-CSRF-Token': CSRF },
      });
      if (r.ok) {
        toast('Escalation denied.', 'ok');
        await loadEscalations(); await loadAuditLog();
      } else {
        const d = await r.json();
        toast('Error: ' + (d.error || 'Unknown error'), 'err');
      }
    } catch(e) {
      toast('Network error: ' + e.message, 'err');
    }
  }

  // ── Utilities ─────────────────────────────────────────────────────────────
  function get(id) { return document.getElementById(id)?.value ?? ''; }
  function set(id, v) { const el = document.getElementById(id); if (el) el.value = v; }

  function escHtml(s) {
    return String(s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  // ── Shared confirm modal ─────────────────────────────────────────────────
  let _confirmCallback = null;
  function showConfirm({ title, body, label, btnClass, onConfirm }) {
    label    = label    || 'Confirm';
    btnClass = btnClass || 'btn-danger';
    document.getElementById('mp-confirm-title').textContent = title || '';
    document.getElementById('mp-confirm-body').textContent  = body;
    const okBtn = document.getElementById('mp-confirm-ok');
    okBtn.textContent = label;
    okBtn.className   = 'btn ' + btnClass;
    _confirmCallback  = onConfirm;
    document.getElementById('mp-confirm-backdrop').style.display = '';
  }
  function confirmModalOk() {
    document.getElementById('mp-confirm-backdrop').style.display = 'none';
    const cb = _confirmCallback;
    _confirmCallback = null;
    if (cb) cb();
  }
  function confirmModalCancel() {
    document.getElementById('mp-confirm-backdrop').style.display = 'none';
    _confirmCallback = null;
  }

  let toastTimer;
  function toast(msg, type) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'show ' + (type || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, 3500);
  }

})();
</script>

<!-- ══ SHARED CONFIRM MODAL ══════════════════════════════════════════════ -->
<div id="mp-confirm-backdrop" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:150">
  <div style="max-width:420px;margin:20vh auto;background:var(--surface);border-radius:var(--radius);padding:22px;color:var(--text);font-family:system-ui,sans-serif;border:1px solid var(--border);box-shadow:var(--shadow-lg)">
    <div id="mp-confirm-title" style="font-size:16px;font-weight:700;margin-bottom:8px"></div>
    <div id="mp-confirm-body" style="font-size:14px;color:var(--text2);margin-bottom:20px;line-height:1.5"></div>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button class="btn btn-ghost" data-action="confirmModalCancel">Cancel</button>
      <button class="btn btn-danger" id="mp-confirm-ok" data-action="confirmModalOk">Confirm</button>
    </div>
  </div>
</div>

${agentEditorHtml()}

<dialog id="sa-modal" aria-labelledby="sa-title">
    <h2 id="sa-title">Service account created</h2>
    <div id="sa-secret">
      <div style="font-size:13px;color:#f59e0b;margin-bottom:10px">Save the token or client configuration now. You can only see these credentials once.</div>
      <div style="font-size:12px;color:var(--text2)">Dedicated Bearer Token (<code>Authorization: Bearer …</code>)</div>
      <div id="sa-out-bearer" style="font-family:monospace;font-size:12px;background:var(--surface2);padding:8px;border-radius:6px;margin:4px 0 8px;word-break:break-all"></div>
      <div style="margin-bottom:12px">
        <button class="btn btn-ghost" type="button" data-action="copyServiceBearer">Copy Bearer token</button>
      </div>
      <div class="field" style="margin-bottom:10px">
        <label for="sa-client-select" style="font-size:12px;color:var(--text2)">Client config snippet</label>
        <select id="sa-client-select" style="width:100%;padding:6px;margin-top:4px;background:var(--surface2);color:var(--text);border:1px solid var(--border);border-radius:6px"></select>
        <div id="sa-snippet-path" style="font-size:11px;color:var(--muted);margin-top:6px;font-family:monospace"></div>
        <div id="sa-snippet-notes" style="font-size:11px;color:var(--muted);margin-top:4px"></div>
        <pre id="sa-out-snippet" style="font-family:monospace;font-size:11px;background:var(--surface2);padding:10px;border-radius:6px;margin:6px 0 8px;overflow:auto;white-space:pre-wrap;word-break:break-all"></pre>
        <div id="sa-env-wrap" style="display:none">
          <div style="font-size:11px;color:var(--text2)">Optional env-var variant</div>
          <pre id="sa-out-env" style="font-family:monospace;font-size:11px;background:var(--surface2);padding:10px;border-radius:6px;margin:4px 0 8px;overflow:auto;white-space:pre-wrap;word-break:break-all"></pre>
        </div>
        <button class="btn btn-ghost" type="button" data-action="copyServiceSnippet">Copy snippet</button>
      </div>
      <details style="margin:10px 0 14px;font-size:12px">
        <summary style="cursor:pointer;color:var(--text2)">OAuth <code>client_id</code> / <code>client_secret</code></summary>
        <div style="font-size:12px;color:var(--text2);margin-top:8px">client_id</div>
        <div id="sa-out-id" style="font-family:monospace;background:var(--surface2);padding:8px;border-radius:6px;margin:4px 0 10px;word-break:break-all"></div>
        <div style="font-size:12px;color:var(--text2)">client_secret</div>
        <div id="sa-out-secret" style="font-family:monospace;background:var(--surface2);padding:8px;border-radius:6px;margin:4px 0 10px;word-break:break-all"></div>
        <button class="btn btn-ghost" type="button" data-action="copySecret">Copy</button>
      </details>
      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button class="btn btn-primary" data-action="closeServiceAccountModal">Done</button>
      </div>
    </div>
</dialog>
</body>
</html>`;
}
