import { ALL_TOOLS, canonicalToolName, TOOL_ALIASES, type ToolName } from "../config/schema.js";
import type { ToolOverride, ToolOverrides } from "./types.js";

/** Shared by the settings preview and the server. Keep this function self-contained. */
export function agentToolEnabled(globalEnabled: boolean, baseEnabled: boolean, override?: ToolOverride): boolean {
  if (override === "allow") return true;
  if (override === false) return false;
  return globalEnabled && (override === true || baseEnabled);
}

const legacyNames = new Map(Object.entries(TOOL_ALIASES).map(([key, value]) => [value, key]));

export function toolSetting<T>(settings: Partial<Record<ToolName, T>> | undefined, tool: ToolName): T | undefined {
  const legacy = legacyNames.get(tool);
  return settings?.[tool] ?? (legacy ? settings?.[legacy as ToolName] : undefined);
}

function isOverride(value: unknown): value is ToolOverride {
  return typeof value === "boolean" || value === "allow";
}

/** Older files may have retired tool names. Never authorize an unregistered name. */
export function validStoredOverrides(value: unknown): boolean {
  return value === undefined || (value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every(isOverride));
}

/** Reject the whole update if any entry is invalid, including ambiguous alias pairs. */
export function parseToolOverrides(value: unknown): { toolOverrides?: ToolOverrides } | { error: string } {
  if (value === undefined) return {};
  if (!validStoredOverrides(value)) return { error: 'Tool overrides must map tool names to true, false or "allow".' };
  const toolOverrides: ToolOverrides = {};
  for (const [name, override] of Object.entries(value as Record<string, ToolOverride>)) {
    const tool = canonicalToolName(name) as ToolName;
    if (!ALL_TOOLS.includes(tool) || Object.hasOwn(toolOverrides, tool)) {
      return { error: "Unknown or duplicate tool in tool overrides." };
    }
    toolOverrides[tool] = override;
  }
  return { toolOverrides };
}
