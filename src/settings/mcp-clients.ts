/**
 * Ready-to-paste MCP client configuration templates for per-agent service
 * accounts (`mp_sa_<clientId>.<clientSecret>`).
 *
 * Every desktop/CLI MCP host gets its own dedicated, revocable service-account
 * bearer token — zero interactive DCR loops, zero approval popup storms, and
 * full GrantManager / audit enforcement on every tool call.
 */

import { claudeDesktopConfigPath } from "./client-config.js";

export type McpClientId =
  | "antigravity"
  | "codex"
  | "grok"
  | "opencode"
  | "hermes"
  | "pi"
  | "claude-code"
  | "claude-desktop"
  | "cursor"
  | "windsurf"
  | "vscode"
  | "gemini-cli"
  | "oauth-client-credentials";

export interface McpClientTemplate {
  id: McpClientId;
  label: string;
  configPath: string;
  format: "json" | "toml" | "yaml" | "shell";
  notes: string;
  snippet: string;
  envSnippet?: string;
}

export interface McpClientTemplateOpts {
  mcpUrl: string;
  bearerToken: string;
  clientId?: string;
  clientSecret?: string;
  platform?: NodeJS.Platform;
}

export const MCP_CLIENT_IDS: readonly McpClientId[] = [
  "antigravity",
  "codex",
  "grok",
  "opencode",
  "hermes",
  "pi",
  "claude-code",
  "claude-desktop",
  "cursor",
  "windsurf",
  "vscode",
  "gemini-cli",
  "oauth-client-credentials",
] as const;

function tomlString(s: string): string {
  return JSON.stringify(s);
}

function yamlString(s: string): string {
  return JSON.stringify(s);
}

function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function deriveTokenUrl(mcpUrl: string): string {
  try {
    const u = new URL(mcpUrl);
    return `${u.origin}/oauth/token`;
  } catch {
    return `${mcpUrl.replace(/\/mcp\/?$/, "")}/oauth/token`;
  }
}

export function buildMcpClientTemplate(
  id: McpClientId,
  opts: McpClientTemplateOpts,
): McpClientTemplate {
  const { mcpUrl, bearerToken, clientId = "<client_id>", clientSecret = "<client_secret>" } = opts;
  const authHeader = `Bearer ${bearerToken}`;
  const desktopPath = (opts.platform ? (
    opts.platform === "win32"
      ? "%APPDATA%\\Claude\\claude_desktop_config.json"
      : opts.platform === "darwin"
        ? "~/Library/Application Support/Claude/claude_desktop_config.json"
        : "~/.config/Claude/claude_desktop_config.json"
  ) : claudeDesktopConfigPath()) ?? "~/.config/Claude/claude_desktop_config.json";

  switch (id) {
    case "antigravity":
      return {
        id,
        label: "Antigravity (IDE / CLI)",
        configPath: "~/.gemini/antigravity/mcp_config.json (or plugin mcp_config.json)",
        format: "json",
        notes: "Add under mcpServers. If you use a migrated-settings plugin config (e.g. ~/.gemini/config/plugins/migrated-settings/mcp_config.json), update that entry instead so it does not trigger background OAuth DCR.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "codex":
      return {
        id,
        label: "OpenAI Codex",
        configPath: "~/.codex/config.toml",
        format: "toml",
        notes: "Uses http_headers for direct static configuration. Prefer the env-var variant below to keep the secret out of config.toml.",
        snippet: [
          "[mcp_servers.mailpouch]",
          `url = ${tomlString(mcpUrl)}`,
          `http_headers = { "Authorization" = ${tomlString(authHeader)} }`,
        ].join("\n"),
        envSnippet: [
          "# Alternative (keeps secret out of config.toml):",
          "[mcp_servers.mailpouch]",
          `url = ${tomlString(mcpUrl)}`,
          'bearer_token_env_var = "MAILPOUCH_TOKEN"',
          "",
          `export MAILPOUCH_TOKEN=${shellSingleQuote(bearerToken)}`,
        ].join("\n"),
      };

    case "grok":
      return {
        id,
        label: "Grok CLI / Build",
        configPath: "~/.grok/config.toml",
        format: "toml",
        notes: "Add to ~/.grok/config.toml (or a repo-level Grok config).",
        snippet: [
          "[mcp_servers.mailpouch]",
          `url = ${tomlString(mcpUrl)}`,
          `headers = { "Authorization" = ${tomlString(authHeader)} }`,
        ].join("\n"),
      };

    case "opencode":
      return {
        id,
        label: "OpenCode",
        configPath: "~/.config/opencode/opencode.json",
        format: "json",
        notes: "Setting \"oauth\": false is required so OpenCode sends the Authorization header instead of probing /.well-known and starting DCR.",
        snippet: JSON.stringify({
          mcp: {
            servers: {
              mailpouch: {
                type: "remote",
                url: mcpUrl,
                oauth: false,
                headers: {
                  Authorization: authHeader,
                },
              },
            },
          },
        }, null, 2),
        envSnippet: JSON.stringify({
          mcp: {
            servers: {
              mailpouch: {
                type: "remote",
                url: mcpUrl,
                oauth: false,
                headers: {
                  Authorization: "Bearer {env:MAILPOUCH_TOKEN}",
                },
              },
            },
          },
        }, null, 2) + `\n\n# export MAILPOUCH_TOKEN=${shellSingleQuote(bearerToken)}`,
      };

    case "hermes":
      return {
        id,
        label: "Hermes Agent",
        configPath: "~/.hermes/config.yaml (+ ~/.hermes/.env)",
        format: "yaml",
        notes: "Add the YAML block to ~/.hermes/config.yaml and store the token in ~/.hermes/.env. Run `hermes mcp test mailpouch` then `/reload-mcp`.",
        snippet: [
          "mcp_servers:",
          "  mailpouch:",
          `    url: ${yamlString(mcpUrl)}`,
          "    headers:",
          '      Authorization: "Bearer ${MAILPOUCH_TOKEN}"',
        ].join("\n"),
        envSnippet: `# Add to ~/.hermes/.env:\nMAILPOUCH_TOKEN=${bearerToken}`,
      };

    case "pi":
      return {
        id,
        label: "Pi Coding Agent",
        configPath: "~/.pi/agent/mcp.json",
        format: "json",
        notes: "Add to global ~/.pi/agent/mcp.json (or project .pi/mcp.json). Supports ${MAILPOUCH_TOKEN} env-var interpolation.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
        envSnippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              url: mcpUrl,
              headers: {
                Authorization: "Bearer ${MAILPOUCH_TOKEN}",
              },
            },
          },
        }, null, 2) + `\n\n# export MAILPOUCH_TOKEN=${shellSingleQuote(bearerToken)}`,
      };

    case "claude-code":
      return {
        id,
        label: "Claude Code",
        configPath: "~/.claude.json",
        format: "json",
        notes: "Merge under mcpServers in ~/.claude.json.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              type: "http",
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "claude-desktop":
      return {
        id,
        label: "Claude Desktop",
        configPath: desktopPath,
        format: "json",
        notes: "Claude Desktop launches remote HTTP servers with custom headers through mcp-remote.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              command: "npx",
              args: [
                "-y",
                "mcp-remote",
                mcpUrl,
                "--header",
                `Authorization:${authHeader}`,
              ],
            },
          },
        }, null, 2),
      };

    case "cursor":
      return {
        id,
        label: "Cursor",
        configPath: "~/.cursor/mcp.json",
        format: "json",
        notes: "Merge under mcpServers in ~/.cursor/mcp.json (or workspace .cursor/mcp.json).",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "windsurf":
      return {
        id,
        label: "Windsurf",
        configPath: "~/.codeium/windsurf/mcp_config.json",
        format: "json",
        notes: "Windsurf uses serverUrl for remote Streamable HTTP MCP servers.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              serverUrl: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "vscode":
      return {
        id,
        label: "VS Code (Copilot MCP)",
        configPath: "~/.config/Code/User/mcp.json (or .vscode/mcp.json)",
        format: "json",
        notes: "VS Code uses top-level \"servers\" instead of \"mcpServers\".",
        snippet: JSON.stringify({
          servers: {
            mailpouch: {
              type: "http",
              url: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "gemini-cli":
      return {
        id,
        label: "Gemini CLI",
        configPath: "~/.gemini/settings.json",
        format: "json",
        notes: "Gemini CLI uses httpUrl for Streamable HTTP MCP endpoints.",
        snippet: JSON.stringify({
          mcpServers: {
            mailpouch: {
              httpUrl: mcpUrl,
              headers: {
                Authorization: authHeader,
              },
            },
          },
        }, null, 2),
      };

    case "oauth-client-credentials":
      return {
        id,
        label: "OAuth client_credentials (curl / scripts)",
        configPath: deriveTokenUrl(mcpUrl),
        format: "shell",
        notes: "For custom scripts or cron jobs that prefer exchanging client_id + client_secret for a 24 h OAuth access token.",
        snippet: [
          `curl -sS -X POST ${shellSingleQuote(deriveTokenUrl(mcpUrl))} \\`,
          `  -u ${shellSingleQuote(`${clientId}:${clientSecret}`)} \\`,
          `  -H 'Content-Type: application/x-www-form-urlencoded' \\`,
          `  -d 'grant_type=client_credentials'`,
        ].join("\n"),
      };
  }
}

export function buildAllMcpClientTemplates(opts: McpClientTemplateOpts): McpClientTemplate[] {
  return MCP_CLIENT_IDS.map((id) => buildMcpClientTemplate(id, opts));
}
