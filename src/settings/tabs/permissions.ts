// src/settings/tabs/permissions.ts
export function buildPermissionsHtml(): string {
  return `
  <div class="section-heading">Global permissions</div>
  <div class="section-subheading">Set the default tools and shared rate limits for AI agents. In <a href="#agents">Agents</a>, you can allow or block individual tools for one agent.</div>

  <div class="card tier-panel">
    <fieldset aria-describedby="tier-description tier-hint">
      <legend class="card-title">Tool Tier</legend>
      <div class="tier-actions">
        <div class="tier-switch">
          <label><input type="radio" name="toolTier" value="core" data-change="previewTier"><span>Core</span></label>
          <label><input type="radio" name="toolTier" value="extended" data-change="previewTier"><span>Extended</span></label>
          <label><input type="radio" name="toolTier" value="complete" data-change="previewTier"><span>Complete</span></label>
        </div>
        <button id="tier-save" class="btn btn-primary" type="button" data-action="saveTier" disabled>Save tier</button>
      </div>
    </fieldset>
    <p id="tier-description"></p>
    <p id="tier-hint">Agents can see and use only enabled tools in their tier, plus individual exceptions. Switching tiers keeps your saved permissions. Changes take effect without a restart.</p>
    <p id="tier-feedback" role="status"></p>
  </div>

  <div class="card">
    <div class="card-title">Permission Presets</div>
    <div class="card-desc">Applying a preset changes permissions across all tiers. Expand a category to adjust individual tools.</div>
    <div class="presets" id="preset-btns">
      <button class="preset-btn" data-preset="full"       data-action="applyPreset">Full Access</button>
      <button class="preset-btn" data-preset="supervised" data-action="applyPreset">Supervised</button>
      <button class="preset-btn" data-preset="send_only"  data-action="applyPreset">Send-Only</button>
      <button class="preset-btn" data-preset="read_only"  data-action="applyPreset">Read-Only</button>
      <button class="preset-btn" data-preset="custom" id="custom-preset-btn" style="display:none" data-action="restoreCustom">Custom</button>
    </div>
    <table style="font-size:12px;color:var(--muted);border-collapse:collapse;width:100%">
      <tr><td style="padding:3px 8px 3px 0;font-weight:600;color:var(--text)">Read-Only</td><td>Reading unlimited. Writing fully blocked.</td></tr>
      <tr><td style="padding:3px 8px 3px 0;font-weight:600;color:var(--text)">Supervised</td><td>All tools in the tier enabled. Higher limits on sending and bulk actions. Lower limits on destructive actions.</td></tr>
      <tr><td style="padding:3px 8px 3px 0;font-weight:600;color:var(--text)">Send-Only</td><td>Reading unlimited. Send ops rate-limited. Actions, deletion, folder writes, and bulk ops disabled.</td></tr>
      <tr><td style="padding:3px 8px 3px 0;font-weight:600;color:var(--text)">Full Access</td><td>All tools in the tier, no rate limits.</td></tr>
    </table>
  </div>

  <div id="categories"></div>

  <div class="actions">
    <button class="btn btn-primary" data-action="savePermissions">Save Permissions</button>
  </div>
  `;
}
