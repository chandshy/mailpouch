import { describe, expect, it } from "vitest";
import { ALL_TOOLS, TOOL_ALIASES } from "../config/schema.js";
import { referencesHiddenTool, visibleToolDefinitions } from "./discovery.js";
import { allToolDefs } from "./registry.js";

describe("agent tool discovery", () => {
  it("does not name other tools in a single-tool grant, including nested schema descriptions", () => {
    const registry = allToolDefs();
    const before = JSON.stringify(registry);
    const names = new Set<string>([...ALL_TOOLS, ...Object.keys(TOOL_ALIASES)]);
    for (const { name } of registry) {
      const visible = visibleToolDefinitions(registry, new Set([name]));
      expect(visible.map(def => def.name)).toEqual([name]);
      const text = JSON.stringify(visible);
      const hidden = text.match(/\b[a-z][a-z0-9_]*\b/g)?.filter(id => names.has(id) && id !== name);
      expect(hidden, name).toEqual([]);
      expect(text, name).not.toContain('"description":""');
    }
    expect(visibleToolDefinitions(registry, new Set())).toEqual([]);
    expect(JSON.stringify(registry)).toBe(before);
  });

  it("filters diagnostic entries for other grants without matching ordinary text", () => {
    const visible = new Set(["get_emails"]);
    expect(referencesHiddenTool(JSON.stringify({ data: { tool: "delete_email" } }), visible)).toBe(true);
    expect(referencesHiddenTool("legacy alias bulk_delete", visible)).toBe(true);
    expect(referencesHiddenTool("get_emails returned 2 emails", visible)).toBe(false);
    expect(referencesHiddenTool("do_not_delete_email", visible)).toBe(false);
  });

  it("preserves references to enabled tools and all schema constraints", () => {
    const registry = allToolDefs();
    const listed = visibleToolDefinitions(registry, new Set(["get_emails_by_label", "get_emails"]));
    const label = listed.find(tool => tool.name === "get_emails_by_label");
    expect(label?.description).toContain("get_emails");
    expect(label).toEqual(registry.find(tool => tool.name === "get_emails_by_label"));
  });
});
