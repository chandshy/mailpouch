import { ALL_TOOLS, TOOL_ALIASES } from "../config/schema.js";
import type { ToolDef } from "./types.js";

const toolNames = new Set<string>([...ALL_TOOLS, ...Object.keys(TOOL_ALIASES)]);
const identifier = /\b[a-z][a-z0-9_]*\b/g;

export function referencesHiddenTool(text: string, visible: ReadonlySet<string>): boolean {
  return text.match(identifier)?.some(name => toolNames.has(name) && !visible.has(name)) ?? false;
}

/** Drop cross-references that would advertise unavailable tools. Keep the
 * primary instruction, field label and safety caveats before such a link. */
function visibleDescription(text: string, visible: ReadonlySet<string>): string {
  const hidden = (part: string) => referencesHiddenTool(part, visible);
  if (!hidden(text)) return text;
  return text.split(/(?<=[.!?])\s+/).map(sentence => {
    if (!hidden(sentence)) return sentence;
    const main = sentence.split(/; | — | \(from | from /, 1)[0];
    if (!main || hidden(main)) return "";
    return main.replace(/[.]?$/, ".");
  }).filter(Boolean).join(" ");
}

/** Filter top-level and nested schema documentation without mutating the
 * shared registry. Only MCP metadata is processed, never user mail. */
export function visibleToolDefinitions(definitions: ToolDef[], allowed: ReadonlySet<string>): ToolDef[] {
  const listed = definitions.filter(def => allowed.has(def.name));
  const visible = new Set(listed.map(def => def.name));
  return JSON.parse(JSON.stringify(listed, (key, value: unknown) =>
    key === "description" && typeof value === "string" ? visibleDescription(value, visible) : value,
  )) as ToolDef[];
}
