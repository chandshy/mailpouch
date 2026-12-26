import { describe, it, expect } from "vitest";
import { MCP_CLIENT_IDS, buildAllMcpClientTemplates, buildMcpClientTemplate } from "./mcp-clients.js";

const SAMPLE_TOKEN = "mp_sa_pmc_0123456789abcdef0123456789abcdef.ExampleTestSecret1234567890";
const SAMPLE_URL = "http://127.0.0.1:8788/mcp";

describe("mcp-clients templates", () => {
  it("builds templates for all supported clients", () => {
    const all = buildAllMcpClientTemplates({
      mcpUrl: SAMPLE_URL,
      bearerToken: SAMPLE_TOKEN,
      clientId: "pmc_0123456789abcdef0123456789abcdef",
      clientSecret: "ExampleTestSecret1234567890",
      platform: "linux",
    });
    expect(all.map((t) => t.id)).toEqual([...MCP_CLIENT_IDS]);
    for (const tpl of all) {
      expect(tpl.label.length).toBeGreaterThan(0);
      expect(tpl.configPath.length).toBeGreaterThan(0);
      expect(tpl.snippet.length).toBeGreaterThan(0);
      if (tpl.format === "json") {
        expect(() => JSON.parse(tpl.snippet)).not.toThrow();
      }
    }
  });

  it("sets oauth: false for OpenCode so it does not trigger DCR", () => {
    const tpl = buildMcpClientTemplate("opencode", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN });
    const parsed = JSON.parse(tpl.snippet) as { mcp: { servers: { mailpouch: { oauth: boolean; headers: { Authorization: string } } } } };
    expect(parsed.mcp.servers.mailpouch.oauth).toBe(false);
    expect(parsed.mcp.servers.mailpouch.headers.Authorization).toBe(`Bearer ${SAMPLE_TOKEN}`);
  });

  it("emits valid TOML keys for Codex and Grok", () => {
    const codex = buildMcpClientTemplate("codex", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN });
    expect(codex.snippet).toContain("[mcp_servers.mailpouch]");
    expect(codex.snippet).toContain("http_headers");
    expect(codex.envSnippet).toContain('bearer_token_env_var = "MAILPOUCH_TOKEN"');

    const grok = buildMcpClientTemplate("grok", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN });
    expect(grok.snippet).toContain("[mcp_servers.mailpouch]");
    expect(grok.snippet).toContain("headers = {");
  });

  it("emits Hermes YAML under top-level mcp_servers with .env token snippet", () => {
    const hermes = buildMcpClientTemplate("hermes", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN });
    expect(hermes.snippet).toContain("mcp_servers:");
    expect(hermes.snippet).toContain("Bearer ${MAILPOUCH_TOKEN}");
    expect(hermes.envSnippet).toContain(`MAILPOUCH_TOKEN=${SAMPLE_TOKEN}`);
  });

  it("includes Antigravity, Pi, Windsurf, VS Code, Gemini CLI, and Claude Desktop formats", () => {
    expect(JSON.parse(buildMcpClientTemplate("antigravity", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN }).snippet).mcpServers.mailpouch.headers.Authorization).toBe(`Bearer ${SAMPLE_TOKEN}`);
    expect(JSON.parse(buildMcpClientTemplate("pi", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN }).snippet).mcpServers.mailpouch.url).toBe(SAMPLE_URL);
    expect(JSON.parse(buildMcpClientTemplate("windsurf", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN }).snippet).mcpServers.mailpouch.serverUrl).toBe(SAMPLE_URL);
    expect(JSON.parse(buildMcpClientTemplate("vscode", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN }).snippet).servers.mailpouch.type).toBe("http");
    expect(JSON.parse(buildMcpClientTemplate("gemini-cli", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN }).snippet).mcpServers.mailpouch.httpUrl).toBe(SAMPLE_URL);
    expect(JSON.parse(buildMcpClientTemplate("claude-desktop", { mcpUrl: SAMPLE_URL, bearerToken: SAMPLE_TOKEN, platform: "win32" }).snippet).mcpServers.mailpouch.args).toContain("mcp-remote");
  });
});
