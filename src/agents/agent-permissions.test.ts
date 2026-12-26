import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentGrantStore } from "./grant-store.js";
import { GrantManager } from "./grant-manager.js";
import { ServiceAccountStore } from "./service-account-store.js";
import { AgentAuditLog } from "./audit.js";
import { registerAgentServices } from "./registry.js";
import { buildPermissions, defaultConfig, loadConfig, saveConfig } from "../config/loader.js";
import { PermissionManager } from "../permissions/manager.js";
import { requestEscalation, approveEscalation, getPendingEscalations, getPendingFilePath } from "../permissions/escalation.js";
import { ALL_TOOLS, toolsForTier } from "../config/schema.js";
import { parseToolOverrides } from "./tool-access.js";

describe("independent agent settings", () => {
  let dir: string;
  let path: string;
  let store: AgentGrantStore;
  let manager: GrantManager;
  let accounts: ServiceAccountStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mailpouch-policy-"));
    vi.stubEnv("HOME", dir);
    vi.stubEnv("USERPROFILE", dir);
    vi.stubEnv("MAILPOUCH_CONFIG", join(dir, "test.json"));
    vi.stubEnv("MAILPOUCH_PENDING", "");
    vi.stubEnv("MAILPOUCH_TIER", "");
    vi.stubEnv("MAILPOUCH_AUDIT", "");
    path = join(dir, "grants.json");
    store = new AgentGrantStore(path);
    accounts = new ServiceAccountStore(join(dir, "services.json"));
    manager = new GrantManager(store, accounts);
    registerAgentServices(store, new AgentAuditLog({ path: join(dir, "audit.jsonl") }), accounts);
    for (const clientId of ["A", "B"]) {
      store.createPending({ clientId, clientName: clientId });
      store.approve({ clientId, preset: "global" });
    }
  });

  afterEach(() => {
    store.close();
    vi.unstubAllEnvs();
    rmSync(dir, { force: true, recursive: true });
  });

  it("follows saved custom switches for every tool and honors only the selected agent's exceptions", () => {
    const globalPermissions = buildPermissions("custom");
    for (const [i, name] of ALL_TOOLS.entries()) globalPermissions.tools[name].enabled = i % 2 === 1;
    const ctx = { globalPreset: globalPermissions.preset, globalPermissions };
    const before = JSON.stringify(globalPermissions);
    const toolOverrides = { send_email: "allow", reply_to_email: false } as const;
    store.approve({ clientId: "A", preset: "global", toolOverrides });
    for (const clientId of ["A", "B"]) {
      const visible = manager.availableTools({ ...ctx, clientId });
      for (const tool of ALL_TOOLS) {
        const expected = clientId === "A" && Object.hasOwn(toolOverrides, tool)
          ? tool === "send_email" : globalPermissions.tools[tool].enabled;
        expect(visible.has(tool), tool).toBe(expected);
        expect(manager.check({ ...ctx, clientId, tool }).allowed, tool).toBe(expected);
      }
    }
    expect(JSON.stringify(globalPermissions)).toBe(before);
    globalPermissions.tools.get_emails.enabled = false;
    expect(manager.availableTools({ ...ctx, clientId: "A" }).has("get_emails")).toBe(false);
    globalPermissions.tools.get_emails.enabled = true;
    expect(manager.availableTools({ ...ctx, clientId: "A" }).has("get_emails")).toBe(true);
    store.approve({ clientId: "A", preset: "global" });
    expect(manager.availableTools({ ...ctx, clientId: "A" })).toEqual(manager.availableTools({ ...ctx, clientId: "B" }));
  });

  it("starts new profiles on Core and applies the same tier to discovery and direct calls", () => {
    expect(defaultConfig().toolTier).toBe("core");
    const globalPermissions = buildPermissions("full");
    const shared = new PermissionManager();
    for (const tier of ["core", "extended", "complete"] as const) {
      const ctx = { clientId: "A", globalPreset: globalPermissions.preset, globalPermissions, globalTier: tier };
      const listed = manager.availableTools(ctx);
      const expected = toolsForTier(tier);
      for (const tool of ALL_TOOLS) {
        expect(listed.has(tool), tool).toBe(expected.has(tool));
        expect(manager.check({ ...ctx, tool }).allowed, tool).toBe(expected.has(tool));
        expect(shared.check(tool, globalPermissions, undefined, tier).allowed, tool).toBe(expected.has(tool));
      }
      for (const tool of ["move_email", "bulk_move_emails"] as const) {
        const args = { targetFolder: " TrAsH ", confirmed: true };
        expect(manager.check({ ...ctx, tool, args }).allowed).toBe(tier === "complete");
        expect(shared.check(tool, globalPermissions, undefined, tier, args).allowed).toBe(tier === "complete");
      }
    }
  });

  it("allows selected Extended tools in Core for one agent while reserving deletion and control for Complete", () => {
    const ctx = { clientId: "A", globalPreset: "full", globalTier: "core" } as const;
    const toolOverrides = {
      bulk_move_emails: "allow", alias_list: "allow", pass_search: "allow", get_email_analytics: "allow",
      get_thread: false, archive_email: true, delete_email: "allow", restart_server: "allow",
    } as const;
    store.approve({ clientId: "A", preset: "global", toolOverrides });
    const visible = manager.availableTools(ctx);
    for (const tool of ["bulk_move_emails", "alias_list", "pass_search", "get_email_analytics"]) {
      expect(visible.has(tool), tool).toBe(true);
      expect(manager.check({ ...ctx, tool }).allowed).toBe(true);
      expect(manager.availableTools({ ...ctx, clientId: "B" }).has(tool)).toBe(false);
    }
    expect(manager.check({ ...ctx, tool: "bulk_move_emails", args: { targetFolder: "Trash" } }).allowed).toBe(false);
    for (const tool of ["archive_email", "get_thread", "restart_server", "delete_email", "bulk_delete"]) {
      expect(visible.has(tool), tool).toBe(false);
      expect(manager.check({ ...ctx, tool }).allowed).toBe(false);
    }
    store.approve({ clientId: "A", preset: "global", toolTier: "extended", toolOverrides });
    expect(manager.availableTools(ctx).has("archive_email")).toBe(true);
    expect(manager.availableTools(ctx).has("get_thread")).toBe(false);
    expect(manager.availableTools(ctx).has("delete_email")).toBe(false);
    store.approve({ clientId: "A", preset: "global", toolTier: "complete", toolOverrides });
    expect(manager.availableTools(ctx).has("delete_email")).toBe(true);
    vi.stubEnv("MAILPOUCH_TIER", "core");
    expect(manager.availableTools(ctx).has("delete_email")).toBe(false);
    expect(manager.check({ ...ctx, tool: "pass_search" }).allowed).toBe(false);
  });

  it("keeps the global rate bucket and limits the exception to one canonical tool", () => {
    const global = buildPermissions("read_only");
    global.tools.bulk_delete_emails.rateLimit = 1;
    const shared = new PermissionManager();
    store.approve({ clientId: "A", preset: "custom", toolOverrides: { bulk_delete_emails: "allow" } });
    const grant = manager.check({ clientId: "A", tool: "bulk_delete", globalPreset: "read_only", globalPermissions: global });
    expect(grant.allowed).toBe(true);
    expect(shared.check("delete_email", global, grant).allowed).toBe(false);
    expect(shared.check("bulk_delete_emails", global).allowed).toBe(false);
    expect(shared.check("bulk_delete_emails", global, grant).allowed).toBe(true);
    expect(shared.check("bulk_delete_emails", global, grant).reason).toMatch(/rate limit/);
    expect(manager.check({ clientId: "B", tool: "bulk_delete", globalPreset: "read_only" }).allowed).toBe(false);
    expect(manager.check({ clientId: "A", tool: "get_emails", globalPreset: "full" }).allowed).toBe(false);
  });

  it("checks identity and folder restrictions even for exceptions and lists without charging quota", () => {
    const accountIdentity = "a".repeat(64);
    const ctx = { clientId: "A", globalPreset: "read_only", targetAccountId: "primary", targetAccountIdentity: accountIdentity, callerIp: "127.0.0.1" } as const;
    store.approve({
      clientId: "A", preset: "global", toolOverrides: { mark_email_read: "allow", send_email: "allow" },
      conditions: { accountId: "primary", accountIdentity, folderAllowlist: ["INBOX"], ipPins: ["127.0.0.1"],
        maxCallsPerHourByTool: { mark_email_read: 1, send_email: 0 } },
    });
    expect(manager.availableTools({ ...ctx, callerIp: "192.0.2.2" }).size).toBe(0);
    expect(manager.availableTools({ ...ctx, targetAccountIdentity: "b".repeat(64) }).size).toBe(0);
    expect(manager.availableTools(ctx).has("mark_email_read")).toBe(true);
    expect(manager.availableTools(ctx).has("send_email")).toBe(false);
    const call = (sourceFolder: string) => manager.check({ ...ctx, tool: "mark_email_read", args: { sourceFolder } });
    expect(call("Sent").allowed).toBe(false);
    expect(call("INBOX").allowed).toBe(true);
    expect(call("INBOX").allowed).toBe(false);
    store.revoke("A");
    expect(manager.availableTools(ctx).size).toBe(0);
    expect(call("INBOX").allowed).toBe(false);
  });

  it("enforces fixed preset limits separately from shared limits and tighter individual caps", () => {
    const ctx = { clientId: "A", globalPreset: "full", tool: "shutdown_server" } as const;
    store.approve({ clientId: "A", preset: "supervised", conditions: { maxCallsPerHourByTool: { shutdown_server: 10 } } });
    for (let i = 0; i < 5; i++) expect(manager.check(ctx).allowed).toBe(true);
    expect(manager.check(ctx).allowed).toBe(false);
    expect(manager.check({ ...ctx, clientId: "B" }).allowed).toBe(true);
    store.approve({ clientId: "B", preset: "supervised", conditions: { maxCallsPerHourByTool: { send_email: 1 } } });
    const send = { ...ctx, clientId: "B", tool: "send_email" };
    expect(manager.check(send).allowed).toBe(true);
    expect(manager.check(send).allowed).toBe(false);
  });

  it("a stale expiry cannot undo subsequent renewal or revocation", () => {
    const first = store.get("A")!.approvedAt;
    store.approve({ clientId: "A", preset: "global" });
    expect(store.markExpired("A", first)).toBeNull();
    expect(store.get("A")?.status).toBe("active");
    store.revoke("A");
    expect(store.markExpired("A")).toBeNull();
    expect(store.get("A")?.status).toBe("revoked");
  });

  it("preserves service edits and expiry through sign-in, process restart and pruning", () => {
    const { account } = accounts.issue({ name: "Scheduled", preset: "full", toolOverrides: { send_email: false } });
    store.ensureActiveServiceGrant(account);
    const { clientId } = account;
    store.approve({ clientId, preset: "global", toolOverrides: { send_email: "allow", get_emails: false },
      conditions: { maxCallsPerHourByTool: { send_email: 3 } }, note: "Reports" });
    const peer = new AgentGrantStore(path);
    try {
      expect(peer.ensureActiveServiceGrant(account)).toMatchObject({
        preset: "global", toolOverrides: { send_email: "allow", get_emails: false }, note: "Reports",
        conditions: { maxCallsPerHourByTool: { send_email: 3 } }, credentialKind: "service_account",
      });
      peer.markExpired(clientId);
      store.prune(0);
      expect(store.ensureActiveServiceGrant(account).status).toBe("expired");
      expect(manager.availableTools({ clientId, globalPreset: "full" }).size).toBe(0);
      accounts.revoke(clientId);
      expect(manager.check({ clientId, tool: "get_emails", globalPreset: "full" }).allowed).toBe(false);
    } finally { peer.close(); }
  });

  it("prevents a stale editor from undoing a later save or revocation in another process", () => {
    const peer = new AgentGrantStore(path);
    try {
      const expectedApprovedAt = store.get("A")!.approvedAt;
      peer.approve({ clientId: "A", preset: "read_only" });
      expect(store.approve({ clientId: "A", preset: "full", expectedApprovedAt })).toBeNull();
      peer.revoke("A");
      expect(store.list({ fresh: true, status: "revoked" }).map(g => g.clientId)).toEqual(["A"]);
      expect(store.approve({ clientId: "A", preset: "full", expectedStatus: "active" })).toBeNull();
    } finally { peer.close(); }
  });

  it("binds escalation approval to one grant and preserves explicit blocks, caps and global permissions", () => {
    saveConfig(defaultConfig());
    const saved = loadConfig()!.permissions;
    store.approve({ clientId: "A", preset: "global", toolOverrides: { forward_email: false },
      conditions: { maxCallsPerHourByTool: { send_email: 2, send_test_email: 0 } } });
    expect(getPendingEscalations()).toEqual([]);
    const request = requestEscalation("send_only", "read_only", "Send the report", { scope: "agent", clientId: "A" });
    if (!request.ok) throw new Error(request.error);
    expect(request.newTools).toContain("send_email");
    expect(request.newTools).not.toContain("send_test_email");
    expect(request.newTools).not.toContain("forward_email");
    expect(approveEscalation(request.id, "browser_ui")).toMatchObject({ ok: true, clientId: "A" });
    expect(store.get("A")).toMatchObject({ preset: "global", toolOverrides: { send_email: "allow", forward_email: false },
      conditions: { maxCallsPerHourByTool: { send_email: 2, send_test_email: 0, reply_to_email: 50 } } });
    expect(store.get("B")?.toolOverrides).toBeUndefined();
    expect(loadConfig()!.permissions).toEqual(saved);
  });

  it("invalidates a stale escalation and keeps requests separate for fresh profiles", () => {
    const firstPath = getPendingFilePath();
    const req = requestEscalation("full", "read_only", "Review", { scope: "agent", clientId: "A" });
    if (!req.ok) throw new Error(req.error);
    store.revoke("A");
    expect(approveEscalation(req.id, "terminal_tui").ok).toBe(false);
    expect(store.get("A")?.status).toBe("revoked");
    vi.stubEnv("MAILPOUCH_CONFIG", join(dir, "second.json"));
    expect(getPendingFilePath()).not.toBe(firstPath);
    expect(getPendingEscalations()).toEqual([]);
  });

  it("only accepts explicit, unambiguous changes for registered tools", () => {
    expect(parseToolOverrides({ bulk_delete: "allow", send_email: false })).toEqual({
      toolOverrides: { bulk_delete_emails: "allow", send_email: false },
    });
    for (const invalid of [null, [], 1, { get_emails: "true" }, { fake: true }, { bulk_delete: true, bulk_delete_emails: false },
      JSON.parse('{"__proto__":true}'), { constructor: false }]) {
      expect(parseToolOverrides(invalid)).toHaveProperty("error");
    }
  });
});
