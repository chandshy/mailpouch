import { buildPermissions, defaultConfig, loadConfig } from "../config/loader.js";
import { ALL_TOOLS, effectiveToolTier, tierIncludes, type PermissionPreset } from "../config/schema.js";
import { grantHasExpired, isServiceAccountGrant } from "./grant-store.js";
import { getAgentGrantStore, getServiceAccountStore } from "./registry.js";
import { agentToolEnabled, toolSetting } from "./tool-access.js";
import type { GrantConditions, ToolOverrides } from "./types.js";

/**
 * Human approval adds only the listed tools to this client. Existing blocks,
 * narrower caps and other conditions survive. Rebuild the proposal at approval
 * time so a changed grant or global default cannot expand the displayed list.
 */
export function agentEscalation(clientId: string, targetPreset: PermissionPreset) {
  const store = getAgentGrantStore();
  const snapshot = store?.getAuthorizationSnapshot(clientId);
  if (!store || snapshot?.kind !== "present" || snapshot.grant.status !== "active" ||
    !snapshot.grant.approvedAt || grantHasExpired(snapshot.grant)) return;
  const grant = snapshot.grant;
  if (isServiceAccountGrant(grant) &&
    getServiceAccountStore()?.getAuthorizationSnapshot(clientId).kind !== "present") return;

  const config = loadConfig() ?? defaultConfig();
  const tier = effectiveToolTier(config.toolTier, grant.toolTier);
  const global = config.permissions;
  const target = buildPermissions(targetPreset).tools;
  const base = grant.preset === "global" ? global.tools : buildPermissions(grant.preset).tools;
  const newTools = ALL_TOOLS.filter(tool => {
    // A preset request cannot implicitly enable tools hidden by a tier.
    if (!tierIncludes(tier, tool)) return false;
    const override = toolSetting(grant.toolOverrides, tool);
    if (override === false || toolSetting(grant.conditions?.maxCallsPerHourByTool, tool) === 0) return false;
    const enabled = agentToolEnabled(global.tools[tool].enabled, grant.preset !== "custom" && base[tool].enabled, override);
    return target[tool].enabled && !enabled;
  });
  return {
    approvedAt: snapshot.grant.approvedAt,
    newTools,
    apply() {
      const toolOverrides: ToolOverrides = { ...grant.toolOverrides };
      const conditions: GrantConditions = { ...grant.conditions };
      const caps = { ...conditions.maxCallsPerHourByTool };
      for (const tool of newTools) {
        toolOverrides[tool] = "allow";
        const limit = target[tool].rateLimit;
        if (limit != null) caps[tool] = Math.min(limit, toolSetting(caps, tool) ?? limit);
      }
      if (Object.keys(caps).length) conditions.maxCallsPerHourByTool = caps;
      return store.approve({
        clientId, preset: grant.preset, toolTier: grant.toolTier, note: grant.note, toolOverrides, conditions,
        expectedStatus: "active", expectedApprovedAt: grant.approvedAt,
      });
    },
  };
}
