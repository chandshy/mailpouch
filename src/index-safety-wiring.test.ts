import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

describe("production safety wiring", () => {
  it("routes every startup credential source through StartupCredentialAccess", () => {
    expect(source).toMatch(/startupCredentialAccess\.migrate\(migrateCredentials\)/);
    expect(source).toMatch(/refreshAuxiliaryServicesFromConfig\(startupCredentialAccess\)/);
    expect(source).toMatch(
      /startupCredentialAccess\.readMailbox\(\s*loadCredentialsFromConfigFile,\s*loadCredentialsFromKeychain,?\s*\)/,
    );
    expect(source).toMatch(/startupCredentialAccess\.readExternal\(loadRemoteSecrets\)/);
    expect(source).toMatch(
      /startupAccess\.readExternal\(loadAuxiliaryCredentialsFromKeychain\)/,
    );
  });

  // A destructive-confirm elicitation awaits user input for an unbounded time.
  // The grant store was re-read afterwards, but the global preset — the other
  // half of the authorization ceiling, and in a different file — was not, so
  // lowering the preset during the confirmation dialog did not take effect and
  // the call proceeded under the revoked, more permissive ceiling.
  it("re-reads the global preset after the destructive-confirm await, not just the grant", () => {
    // The final pre-dispatch check must consume a freshly-read preset...
    expect(source).toMatch(
      /const finalConfig = loadConfig\(\) \?\? defaultConfig\(\);/,
    );
    expect(source).toMatch(/globalPreset: finalConfig\.permissions\.preset,\n\s*globalPermissions: finalConfig\.permissions,\n\s*globalTier: finalConfig\.toolTier,\n\s*\}, \{ snapshot: grantSnapshot \}\)/);
    // ...and must NOT fall back to the value captured before the await.
    expect(source).not.toMatch(/globalPreset,\n\s*\}, \{ snapshot: grantSnapshot \}\)/);
  });

  it("rejects unregistered tool names before the escalation pre-gate", () => {
    const reject = source.indexOf("if (!Object.hasOwn(_escalationHandlers, name) && !Object.hasOwn(_toolHandlers, name))");
    const escalation = source.indexOf("if (_escalationHandlers[name])");
    expect(reject).toBeGreaterThan(-1);
    expect(reject).toBeLessThan(escalation);
  });

  it("resolves the local stdio caller per call so gates never see 'no caller' while local gating is on", () => {
    // No handshake-only cached caller: a skipped notifications/initialized or a
    // failed registration must not leave the gate with an undefined caller.
    expect(source).not.toMatch(/_stdioCaller/);
    expect(source.match(/currentCaller\(\) \?\? localCaller\(\)/g)).toHaveLength(6);
    const body = source.slice(source.indexOf("function localCaller()"), source.indexOf("server.oninitialized"));
    expect(body).toMatch(/if \(!agentGrants\.get\(clientId\)\) agentGrants\.createPending/);
    // Registration failure must still return the identity (gate then denies: no grant).
    expect(body).toMatch(/\}\s*catch \(err: unknown\) \{[\s\S]*?\}\s*return \{ clientId, clientName: name \};/);
  });

  it("resources/prompts apply the global permission preset even for a trusted local caller", () => {
    const start = source.indexOf("function requireReadSurfaceAccess(");
    const body = source.slice(start, source.indexOf("const grantSnapshot = grantManager.getAuthorizationSnapshot(caller.clientId);", start));
    expect(body).toMatch(/if \(!caller\) \{[\s\S]*permissions\.check\(tool, config\.permissions, undefined, config\.toolTier, args\)[\s\S]*return \{ accountId: activeAccountId, accountIdentity, services \};/);
  });

  it("the native approval dialog only decides grants that are still pending", () => {
    expect(source).toMatch(/agentGrants\.approve\(\{ clientId: grant\.clientId, preset, onlyIfPending: true \}\)/);
    expect(source).toMatch(/agentGrants\.deny\(grant\.clientId, "Denied at the on-screen prompt", \{ onlyIfPending: true \}\)/);
  });

  it("binds the request-local mailbox identity around the real tool handler invocation", () => {
    expect(source).toMatch(
      /withE2EMailboxIdentity\(\s*args as Record<string, unknown>,\s*\(\) => handler\(ctx\),\s*\)/,
    );
  });

  it("threads MCP cancellation into an absolute routed mailbox-mutation deadline", () => {
    expect(source).toMatch(
      /setRequestHandler\(CallToolRequestSchema, async \(request, extra\) =>/,
    );
    expect(source).toMatch(
      /const mailboxMutationDeadlineAt = Date\.now\(\) \+ MAILBOX_MUTATION_DEADLINE_MS/,
    );
    expect(source).toMatch(/signal: extra\.signal/);
    expect(source).toMatch(
      /routedImapService\.abortPrimaryMutationTransport/,
    );
  });

  it("reconnects before every mailbox mutation handler and preserves deadline guidance", () => {
    expect(source).toMatch(
      /if \(MAILBOX_MUTATION_TOOLS\.has\(name\)\) \{\s*await routedImapService\.ensureMutationConnection\(\);\s*\}/,
    );
    expect(source).toMatch(
      /if \(error instanceof MailboxMutationDeadlineError\) return error\.message/,
    );
  });
});
