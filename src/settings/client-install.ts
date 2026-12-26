/** Optional native installers. Named apps appear only when choosing a real config file. */
export const LOCAL_CLIENT_INSTALLERS = [
  { id: "claude-code", label: "Claude Code", restart: false },
  { id: "claude-desktop", label: "Claude Desktop", restart: true },
] as const;

export function clientInstallHtml(group: "wiz" | "cc"): string {
  return `
    <details class="client-install" style="margin-top:12px">
      <summary style="cursor:pointer">Write directly to a supported app</summary>
      <div class="actions" style="margin-top:8px;flex-wrap:wrap">
        <select id="${group}-installer" data-change="selectInstaller" data-group="${group}" aria-label="Choose an installed AI client">
          <option value="">Choose an app…</option>
          ${LOCAL_CLIENT_INSTALLERS.map(app => `<option value="${app.id}">${app.label}</option>`).join("")}
        </select>
        <button class="btn btn-ghost" id="${group}-install" data-action="installClient" data-group="${group}" disabled>Write configuration</button>
        <button class="btn btn-ghost" id="${group}-restart" data-action="restartClient" data-group="${group}" style="display:none">Restart app</button>
      </div>
      <p id="${group}-result" role="status" style="margin-top:6px;overflow-wrap:anywhere"></p>
    </details>`;
}
