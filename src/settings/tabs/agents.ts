// src/settings/tabs/agents.ts
export function buildAgentsHtml(): string {
  return `
  <div class="ag-heading">
    <div class="section-heading">Agent permissions</div>
    <button class="btn btn-ghost" data-action="refreshAgents">Refresh</button>
    <button class="btn btn-primary" id="ag-create" data-action="openServiceAccountModal" disabled>New service account</button>
  </div>
  <p class="section-subheading">Review each AI client’s request and choose its tools. New approvals follow global defaults until you allow or block a tool for that agent. Use a separate service account for each unattended client.</p>

  <div class="card ag-panel">
    <div class="ag-tabs" role="group" aria-label="Filter agents">
      <button class="btn btn-ghost" data-action="switchAgentFilter" data-filter="pending">Pending <span id="ag-count-pending">0</span></button>
      <button class="btn btn-ghost" data-action="switchAgentFilter" data-filter="active">Active <span id="ag-count-active">0</span></button>
      <button class="btn btn-ghost" data-action="switchAgentFilter" data-filter="expired">Expired <span id="ag-count-expired">0</span></button>
      <button class="btn btn-ghost" data-action="switchAgentFilter" data-filter="revoked">Revoked <span id="ag-count-revoked">0</span></button>
      <button class="btn btn-ghost" data-action="switchAgentFilter" data-filter="audit">Audit log</button>
    </div>
    <div id="agents-list"><p class="ag-empty">Loading agents…</p></div>
    <div id="agents-audit" hidden>
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr>
          <th style="text-align:left;padding:6px;border-bottom:1px solid #333">Time (ET)</th>
          <th style="text-align:left;padding:6px;border-bottom:1px solid #333">Agent</th>
          <th style="text-align:left;padding:6px;border-bottom:1px solid #333">Tool</th>
          <th style="text-align:left;padding:6px;border-bottom:1px solid #333">Outcome</th>
          <th style="text-align:right;padding:6px;border-bottom:1px solid #333">ms</th>
        </tr></thead>
        <tbody id="agents-audit-body"></tbody>
      </table>
    </div>
  </div>
  `;
}
