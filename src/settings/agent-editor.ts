import type { AgentGrant, AgentPreset, GrantConditions, ToolOverrides } from "../agents/types.js";
import { agentToolEnabled } from "../agents/tool-access.js";
import { MAX_AGENT_TOOL_CALLS_PER_HOUR } from "../agents/grant-conditions.js";
import { PERMISSION_PRESETS, TOOL_ALIASES, type ToolTier } from "../config/schema.js";
import { buildPermissions } from "../config/loader.js";

type GrantForModal = Pick<AgentGrant, "preset" | "toolTier" | "conditions" | "toolOverrides" | "note">;

export interface GrantModalState {
  preset: AgentPreset;
  toolTier?: ToolTier;
  duration: "1h" | "24h" | "7d" | "never" | "custom";
  customExpiry: string;
  folders: string;
  ipPins: string;
  accountId: string;
  note: string;
  toolOverrides: ToolOverrides;
  caps: NonNullable<GrantConditions["maxCallsPerHourByTool"]>;
}

// These functions are also embedded in the nonce-protected settings script.
// Keep them independent of module state and normalize old tool aliases once.
export function grantModalState(current: GrantForModal | null, aliases: Readonly<Record<string, string>> = {}): GrantModalState {
  const conditions = current?.conditions;
  const expiry = conditions?.expiresAt ? new Date(conditions.expiresAt) : null;
  const toolOverrides = { ...current?.toolOverrides };
  const caps = { ...conditions?.maxCallsPerHourByTool };
  for (const [alias, name] of Object.entries(aliases)) {
    for (const map of [toolOverrides, caps] as Record<string, unknown>[]) {
      if (!Object.hasOwn(map, alias)) continue;
      if (!Object.hasOwn(map, name)) map[name] = map[alias];
      delete map[alias];
    }
  }
  return {
    preset: current?.preset ?? "global",
    toolTier: current?.toolTier,
    duration: expiry ? "custom" : "never",
    customExpiry: expiry
      ? new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
      : "",
    folders: (conditions?.folderAllowlist ?? []).join("\n"),
    ipPins: (conditions?.ipPins ?? []).join(", "),
    accountId: conditions?.accountId ?? "",
    note: current?.note ?? "",
    toolOverrides, caps,
  };
}

export function buildGrantApprovalBody(current: GrantForModal | null, form: GrantModalState, now = Date.now()): GrantForModal {
  // Only send editable restrictions. The API owns the mailbox identity binding.
  const conditions: GrantConditions = {};
  if (form.duration === "custom") {
    if (!form.customExpiry) throw new Error("Choose an expiry date and time.");
    const originalExpiry = current?.conditions?.expiresAt;
    conditions.expiresAt = originalExpiry && form.customExpiry === grantModalState(current).customExpiry
      ? originalExpiry : new Date(form.customExpiry).toISOString();
  } else if (form.duration !== "never") {
    const hours = { "1h": 1, "24h": 24, "7d": 168 }[form.duration];
    conditions.expiresAt = new Date(now + hours * 3_600_000).toISOString();
  }
  const folders = form.folders.split("\n").map(value => value.trim()).filter(Boolean);
  const ipPins = form.ipPins.split(",").map(value => value.trim()).filter(Boolean);
  if (folders.length) conditions.folderAllowlist = folders;
  if (ipPins.length) conditions.ipPins = ipPins;
  if (form.accountId) conditions.accountId = form.accountId;
  if (Object.keys(form.caps).length) conditions.maxCallsPerHourByTool = { ...form.caps };
  return {
    preset: form.preset,
    toolTier: form.toolTier,
    conditions: Object.keys(conditions).length ? conditions : undefined,
    toolOverrides: Object.keys(form.toolOverrides).length ? { ...form.toolOverrides } : undefined,
    note: form.note === (current?.note ?? "") ? current?.note : (form.note.trim() || undefined),
  };
}

export function agentEditorHtml(): string {
  return `
<dialog id="grant-modal" aria-labelledby="gm-title" aria-describedby="gm-subtitle">
  <div class="gm-header">
    <h2 id="gm-title">Agent permissions</h2>
    <p id="gm-subtitle"></p>
    <label id="gm-name-field" hidden>Service account name
      <input id="gm-name" type="text" maxlength="100" placeholder="Daily summary" autocomplete="off">
    </label>
    <div class="gm-toolbar">
      <label>Start from
        <select id="gm-preset" data-change="updateGrantTools" autofocus>
          <option value="global">Global defaults</option>
          <option value="read_only">Read only</option>
          <option value="send_only">Send only</option>
          <option value="supervised">Supervised</option>
          <option value="full">Full</option>
          <option value="custom">No tools</option>
        </select>
      </label>
      <label>Tool Tier
        <select id="gm-tier" data-change="updateGrantTools">
          <option value="">Global tier</option>
          <option value="core">Core</option>
          <option value="extended">Extended</option>
          <option value="complete">Complete</option>
        </select>
      </label>
      <button class="btn btn-ghost" type="button" id="gm-reset" data-action="resetGrantTools">Reset tools to global</button>
    </div>
    <p id="gm-help"></p>
  </div>
  <div class="gm-body">
    <details id="gm-restrictions">
      <summary id="gm-restrictions-summary">Access conditions and notes</summary>
      <div class="gm-fields">
        <label>Account<select id="gm-account"></select></label>
        <label>Access expires
          <select id="gm-duration" data-change="updateGrantDuration">
            <option value="never">Never</option><option value="1h">In 1 hour</option>
            <option value="24h">In 24 hours</option><option value="7d">In 7 days</option>
            <option value="custom">At a specific time</option>
          </select>
        </label>
        <label id="gm-expiry-field" hidden>Local date and time<input type="datetime-local" id="gm-custom-expiry"></label>
        <label>Folders, one per line<textarea rows="2" id="gm-folders" placeholder="All folders"></textarea></label>
        <label>IP addresses, comma-separated<input id="gm-ip" type="text" placeholder="Any IP address"></label>
        <label class="gm-note">Note<input type="text" id="gm-note" maxlength="240"></label>
      </div>
    </details>
    <div class="gm-search">
      <input id="gm-search" type="search" aria-label="Search tools" placeholder="Search tools or categories" data-input="filterGrantTools">
      <select id="gm-filter" aria-label="Show tools" data-change="filterGrantTools">
        <option value="all">All tools</option><option value="changed">Exceptions and caps</option>
        <option value="on">Enabled</option><option value="off">Disabled</option>
      </select>
    </div>
    <label id="gm-outside-label"><input type="checkbox" id="gm-outside" data-change="filterGrantTools"> Show Extended tools for individual exceptions</label>
    <p class="gm-hint">Allow overrides a global block for this agent. Block hides the tool and prevents use. Shared and preset limits still apply. Set a lower hourly cap to restrict further. Zero blocks the tool.</p>
    <div id="gm-tools"></div>
    <p id="gm-empty" hidden>No matching tools in this tier. Change the tier, clear the search or try a different filter.</p>
    <p class="gm-hint">Deletion and server controls require Complete. Optional tools need their integration configured. Setup status and permission requests are always available.</p>
  </div>
  <div class="gm-footer">
    <p id="gm-error" role="alert" hidden></p>
    <div class="gm-actions">
      <div id="gm-count" role="status"></div>
      <button class="btn btn-ghost" id="gm-cancel" data-action="closeGrantModal">Cancel</button>
      <button class="btn btn-primary" id="gm-submit" data-action="submitGrantModal">Save changes</button>
    </div>
  </div>
</dialog>`;
}

export function agentEditorScript(): string {
  const toolsByPreset = Object.fromEntries(PERMISSION_PRESETS.map(preset => [
    preset, preset === "custom" ? {} : buildPermissions(preset).tools,
  ]));
  return String.raw`
  ${grantModalState.toString()}
  ${buildGrantApprovalBody.toString()}
  ${agentToolEnabled.toString()}
  const grantBases = ${JSON.stringify(toolsByPreset)};
  const grantAliases = ${JSON.stringify(TOOL_ALIASES)};
  const grantMaxCap = ${MAX_AGENT_TOOL_CALLS_PER_HOUR};
  const grantLabels = {global:'Global defaults', read_only:'Read only', send_only:'Send only',
    supervised:'Supervised', full:'Full', custom:'No tools'};
  const gm = id => document.getElementById('gm-' + id);
  let grantEditor = null;

  function grantToolOn(grant, defaults, tool) {
    const base = grant.preset === 'global' || grantBases[grant.preset]?.[tool]?.enabled === true;
    return inGrantTier(grant, defaults, tool) && !!defaults?.tools?.[tool] && grant.caps[tool] !== 0 &&
      agentToolEnabled(defaults.tools[tool].enabled, base, grant.toolOverrides[tool]);
  }

  function grantTier(state, defaults) {
    return defaults.tierOverride || state.toolTier || defaults.tier || 'complete';
  }

  function inGrantTier(state, defaults, tool) {
    const tier = grantTier(state, defaults);
    return TIER_TOOLS[tier].includes(tool) ||
      (!defaults.tierOverride && state.toolOverrides[tool] === 'allow' && TIER_TOOLS.extended.includes(tool));
  }

  function grantToolSummary(state, defaults) {
    const tier = grantTier(state, defaults);
    const available = ALL_TOOLS.filter(tool => inGrantTier(state, defaults, tool));
    const enabled = available.filter(tool => grantToolOn(state, defaults, tool)).length;
    const changed = Object.keys(state.toolOverrides).length;
    const caps = Object.keys(state.caps).length;
    return TIER_NAMES[tier] + ' · ' + enabled + ' of ' + available.length + ' enabled' +
      (changed ? ' · ' + changed + (changed === 1 ? ' override' : ' overrides') : '') +
      (caps ? ' · ' + caps + (caps === 1 ? ' cap' : ' caps') : '');
  }

  function grantToolRows(state, defaults) {
    return Object.entries(CATEGORIES).map(([key, cat]) => {
      const rows = cat.tools.map(tool => {
        const key = escHtml(tool);
        const global = defaults.tools[tool];
        const shared = global?.rateLimit ? ' · ' + global.rateLimit + '/' + (global.rateLimitWindow || 'hour') + ' shared' : '';
        const inherited = state.toolOverrides[tool] === true ? '<option value="legacy">If global</option>' : '';
        return '<div class="gm-tool" data-tool="' + key + '" data-category="' + escHtml(cat.label) + '">' +
          '<div class="gm-tool-info"><label for="gm-access-' + key + '">' + key + '</label>' +
          '<small>Global switch ' + (global?.enabled ? 'on' : 'off') + shared + '<span></span></small></div>' +
          '<select id="gm-access-' + key + '" data-change="changeGrantTool" data-tool="' + key + '">' +
          '<option value="default">Default</option><option value="allow">Allow</option><option value="block">Block</option>' +
          inherited + '</select>' +
          '<input type="number" min="0" step="1" max="' + grantMaxCap + '" placeholder="—" inputmode="numeric"' +
          ' aria-label="Hourly cap for ' + key + '" id="gm-cap-' + key + '" data-input="changeGrantCap" data-tool="' + key + '">' +
          '<strong id="gm-state-' + key + '"></strong></div>';
      }).join('');
      return '<div class="gm-category" data-key="' + escHtml(key) + '"><div class="gm-columns"><h3>' + escHtml(cat.label) +
        '</h3><span>Access</span><span>Per hour</span><span>Result</span></div>' + rows + '</div>';
    }).join('');
  }

  async function openGrantModal(clientId) {
    const creating = !clientId;
    const agent = creating ? null : agentRows.find(g => g.clientId === clientId);
    if (!creating && !agent) { toast('Refresh the agent list and try again.', 'err'); return; }
    const pending = agent?.status === 'pending';
    const current = pending ? null : agent;
    const state = grantModalState(current, grantAliases);
    const defaults = agentDefaults;
    if (!defaults) { toast('Load the saved global defaults before editing.', 'err'); return; }
    const editor = {agent, current, state, defaults, saving:false};
    grantEditor = editor;
    gm('title').textContent = creating ? 'Create service account' : pending ? 'Approve agent' : 'Agent permissions';
    gm('subtitle').textContent = creating ? 'Use a separate credential for each unattended AI client or script.' :
      agent.clientName + ' · ' + agent.clientId;
    gm('submit').textContent = creating ? 'Create account' : pending ? 'Save and approve' :
      agent.status === 'expired' ? 'Renew access' : 'Save changes';
    gm('name-field').hidden = !creating;
    gm('name').value = '';
    gm('error').hidden = true;
    gm('preset').options[0].textContent = 'Global (' + (defaults.preset === 'custom' ? 'Custom' : grantLabels[defaults.preset]) + ')';
    gm('preset').value = state.preset;
    gm('tier').options[0].textContent = 'Global (' + TIER_NAMES[defaults.tier] + ')';
    gm('tier').value = state.toolTier ?? '';
    gm('tier').disabled = !!defaults.tierOverride;
    gm('duration').value = state.duration;
    gm('custom-expiry').value = state.customExpiry;
    updateGrantDuration();
    gm('folders').value = state.folders;
    gm('ip').value = state.ipPins;
    gm('note').value = state.note;
    gm('account').replaceChildren(new Option('All accounts',''));
    if (state.accountId) gm('account').add(new Option(state.accountId, state.accountId));
    gm('account').value = state.accountId;
    const scopes = [state.accountId && 'account', state.folders && 'folders', state.ipPins && 'IP addresses', state.customExpiry && 'expiry'].filter(Boolean);
    gm('restrictions-summary').textContent = 'Access conditions and notes' + (scopes.length ? ' · ' + scopes.join(', ') : '');
    gm('restrictions').open = agent?.status === 'expired' || !!state.accountId;
    gm('search').value = '';
    gm('filter').value = 'all';
    gm('outside').checked = false;
    gm('tools').innerHTML = grantToolRows(state, defaults);
    for (const tool of ALL_TOOLS) {
      const value = state.toolOverrides[tool];
      gm('access-' + tool).value = value === true ? 'legacy' : value === false ? 'block' : value || 'default';
      gm('cap-' + tool).value = state.caps[tool] ?? '';
    }
    updateGrantTools();
    const dialog = document.getElementById('grant-modal');
    dialog.oncancel = event => { event.preventDefault(); closeGrantModal(); };
    dialog.showModal();
    dialog.querySelector('.gm-body').scrollTop = 0;
    if (creating) gm('name').focus();
    try {
      const response = await fetch('/api/accounts');
      if (!response.ok) throw new Error();
      const {accounts} = await response.json();
      if (grantEditor !== editor) return;
      const selection = gm('account').value;
      for (const a of accounts) {
        const name = a.name + ' (' + a.id + ')';
        if (a.id === state.accountId) gm('account').options[1].textContent = name;
        else gm('account').add(new Option(name, a.id));
      }
      gm('account').value = selection;
    } catch {
      if (grantEditor === editor) grantError('Account options could not load. Reopen the editor to retry.');
    }
  }

  function updateGrantDuration() {
    gm('expiry-field').hidden = gm('duration').value !== 'custom';
  }

  function filterGrantTools() {
    const query = gm('search').value.trim().toLowerCase().replace(/_/g, ' ');
    const filter = gm('filter').value;
    let count = 0;
    const {state, defaults} = grantEditor;
    const includeExtended = !gm('outside-label').hidden && gm('outside').checked;
    for (const group of gm('tools').children) {
      let any = false;
      for (const row of group.querySelectorAll('.gm-tool')) {
        const {tool, category, on, changed} = row.dataset;
        const matches = (tool + ' ' + category).toLowerCase().replace(/_/g, ' ').includes(query);
        const inScope = inGrantTier(state, defaults, tool) || (includeExtended && TIER_TOOLS.extended.includes(tool));
        row.hidden = !inScope || !matches || (filter === 'changed' ? changed !== 'true' : filter !== 'all' && filter !== on);
        if (!row.hidden) { any = true; count++; }
      }
      group.hidden = !any;
      if (group.dataset.key === 'drafts') {
        const advanced = group.querySelector('.gm-tool:not([hidden]):not([data-tool=save_draft])');
        group.querySelector('h3').textContent = advanced ? CATEGORIES.drafts.label : 'Drafts';
      }
    }
    gm('empty').hidden = count !== 0;
  }

  function updateGrantTools() {
    const {state, defaults} = grantEditor;
    state.preset = gm('preset').value;
    state.toolTier = gm('tier').value || undefined;
    const tier = grantTier(state, defaults);
    gm('outside-label').hidden = tier !== 'core' || !!defaults.tierOverride;
    gm('help').textContent = state.preset === 'global'
      ? 'Default follows future changes to global permissions.'
      : state.preset === 'custom' ? 'Only tools you allow here are enabled.'
      : 'Default requires both this preset and the saved global permissions to allow a tool.';
    if (defaults.tierOverride) gm('help').textContent += ' MAILPOUCH_TIER forces ' + TIER_NAMES[defaults.tierOverride] + '.';
    for (const tool of ALL_TOOLS) {
      const enabled = grantToolOn(state, defaults, tool);
      const cap = gm('cap-' + tool);
      const presetLimit = grantBases[state.preset]?.[tool]?.rateLimit;
      cap.placeholder = presetLimit ? String(presetLimit) : '—';
      cap.parentElement.querySelector('small span').textContent = presetLimit ? ' · Preset ' + presetLimit + '/hour' : '';
      cap.title = presetLimit ? 'Preset limit of ' + presetLimit + ' calls per hour. Enter a lower cap to restrict further.' :
        'Leave blank for no additional cap. Zero blocks the tool.';
      const output = gm('state-' + tool);
      const outside = !TIER_TOOLS[tier].includes(tool);
      output.textContent = enabled ? 'On' : 'Off';
      output.parentElement.querySelector('small').dataset.tier = outside ? 'Extended' : '';
      output.parentElement.dataset.on = enabled ? 'on' : 'off';
      output.parentElement.dataset.changed = String(state.toolOverrides[tool] !== undefined || state.caps[tool] !== undefined);
    }
    gm('count').textContent = grantToolSummary(state, defaults);
    gm('reset').disabled = state.preset === 'global' && !state.toolTier && !Object.keys(state.toolOverrides).length && !Object.keys(state.caps).length;
    filterGrantTools();
  }

  function changeGrantTool(el) {
    const overrides = grantEditor.state.toolOverrides;
    if (el.value === 'default') delete overrides[el.dataset.tool];
    else overrides[el.dataset.tool] = el.value === 'allow' ? 'allow' : el.value === 'legacy';
    updateGrantTools();
  }

  function changeGrantCap(el) {
    const caps = grantEditor.state.caps;
    if (!el.validity.valid) return;
    if (el.value === '') delete caps[el.dataset.tool];
    else caps[el.dataset.tool] = el.valueAsNumber;
    updateGrantTools();
  }

  function resetGrantTools() {
    grantEditor.state.caps = {};
    grantEditor.state.toolOverrides = {};
    gm('preset').value = 'global';
    gm('tier').value = '';
    gm('outside').checked = false;
    for (const tool of ALL_TOOLS) {
      gm('access-' + tool).value = 'default';
      gm('cap-' + tool).value = '';
    }
    updateGrantTools();
  }

  function closeGrantModal() {
    if (grantEditor?.saving) return;
    document.getElementById('grant-modal').close();
    grantEditor = null;
    refreshAgents();
  }

  function grantError(message) {
    gm('error').textContent = message;
    gm('error').hidden = false;
  }

  async function submitGrantModal() {
    if (!grantEditor || grantEditor.saving) return;
    const {agent, current, state} = grantEditor;
    const name = gm('name').value.trim();
    if (!agent && !name) { gm('name').focus(); grantError('Enter a service account name.'); return; }
    const invalid = gm('tools').querySelector('input:invalid');
    if (invalid) {
      gm('filter').value = 'all';
      // Reveal invalid input without changing the tier the operator chose.
      if (!TIER_TOOLS[grantTier(state, grantEditor.defaults)].includes(invalid.dataset.tool)) {
        if (TIER_TOOLS.extended.includes(invalid.dataset.tool) && !gm('outside-label').hidden) gm('outside').checked = true;
        else {
          grantError('Return to the previous tier to fix the hourly cap for ' + invalid.dataset.tool + '.');
          return;
        }
      }
      gm('search').value = '';
      filterGrantTools();
      invalid.focus();
      grantError('Enter a whole number between 0 and ' + grantMaxCap + ' for ' + invalid.dataset.tool + '.');
      return;
    }
    grantEditor.saving = true;
    gm('submit').disabled = gm('cancel').disabled = true;
    gm('error').hidden = true;
    try {
      const body = buildGrantApprovalBody(current, {
        ...state, duration:gm('duration').value, customExpiry:gm('custom-expiry').value,
        accountId:gm('account').value, folders:gm('folders').value, ipPins:gm('ip').value, note:gm('note').value,
      });
      if (body.conditions?.expiresAt && Date.parse(body.conditions.expiresAt) <= Date.now()) {
        gm('restrictions').open = true;
        gm('duration').focus();
        throw new Error('Choose a future expiry time or select Never.');
      }
      if (agent) {
        body.expectedStatus = agent.status;
        body.expectedApprovedAt = agent.approvedAt ?? null;
      } else body.name = name;
      const url = agent ? '/api/agents/' + encodeURIComponent(agent.clientId) + '/approve' : '/api/agents/service-account';
      const response = await fetch(url, {
        method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':CSRF}, body:JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Save failed. Check the settings and retry.');
      grantEditor.saving = false;
      if (agent?.status !== 'active') agentFilter = 'active';
      closeGrantModal();
      if (!agent) revealServiceAccount(result);
      else toast('Permissions saved for ' + agent.clientName + '.', 'ok');
    } catch (e) {
      grantError(e.message);
    } finally {
      if (grantEditor) grantEditor.saving = false;
      gm('submit').disabled = gm('cancel').disabled = false;
    }
  }`;
}
