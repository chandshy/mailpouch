/**
 * Tests for the shared connection check (browser /api/test-connection + TUI).
 *
 * The contract that matters: a port that is OPEN but failing AUTH (e.g. a
 * Bridge 454) must report { reachable: true, authenticated: false } — never a
 * green "reachable". And an unreachable port reports authenticated: null
 * (auth not attempted), not false.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { defaultConfig, loadConfig, saveConfig } from "../config/loader.js";
import { loadAccountCredentials, loadCredentials } from "../security/keychain.js";
import { CredentialEncryption } from "../crypto/credential-encryption.js";
import type { AccountSpec } from "../accounts/types.js";

vi.mock("../security/keychain.js", () => ({
  loadAccountCredentials: vi.fn(),
  loadCredentials: vi.fn(),
}));

// Toggle network behaviour per test via globals the mocks read.
declare global {
  // eslint-disable-next-line no-var
  var __tcpOk: boolean; var __imapAuthOk: boolean; var __smtpAuthOk: boolean; var __imapHang: boolean;
  // Lets a test make the "server" answer with a hostile AUTH-failure string.
  var __imapAuthErrorText: string | undefined;
}

vi.mock("net", () => {
  class Socket {
    private h: Record<string, (arg?: unknown) => void> = {};
    setTimeout() { /* noop */ }
    on(ev: string, fn: (arg?: unknown) => void) { this.h[ev] = fn; return this; }
    destroy() { /* noop */ }
    connect() {
      queueMicrotask(() => {
        if (globalThis.__tcpOk) this.h["connect"]?.();
        else this.h["error"]?.(new Error("ECONNREFUSED"));
      });
    }
  }
  return { Socket };
});

vi.mock("imapflow", () => {
  const ImapFlow = vi.fn(function () {
    return {
      connect: () => globalThis.__imapHang
        ? new Promise(() => { /* never settles — simulates Bridge stalling mid-AUTH */ })
        : globalThis.__imapAuthOk
          ? Promise.resolve()
          : Promise.reject(Object.assign(new Error("auth"), { responseText: globalThis.__imapAuthErrorText ?? "AUTHENTICATIONFAILED" })),
      logout: () => Promise.resolve(),
      close: () => { /* noop */ },
    };
  });
  return { ImapFlow };
});

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: () => globalThis.__smtpAuthOk
        ? Promise.resolve(true)
        : Promise.reject(Object.assign(new Error("Invalid login"), { responseCode: 454, response: "454 4.7.0 invalid username or password" })),
      close: () => { /* noop */ },
    })),
  },
}));

import { checkConnections, probeImap, probeSmtp, isAllowedProbeHost } from "./connection-check.js";

beforeEach(() => {
  globalThis.__tcpOk = true;
  globalThis.__imapAuthOk = true;
  globalThis.__smtpAuthOk = true;
  globalThis.__imapHang = false;
  globalThis.__imapAuthErrorText = undefined;
});

// A remote IMAP/SMTP server controls its own AUTH-failure text, and that text
// is rendered BOTH in the browser settings UI and written straight to stdout by
// the TUI. Escape sequences smuggled through it can clear or repaint the
// terminal — e.g. forging a green "connected" line over a real failure.
describe("remote error text cannot carry terminal escape sequences", () => {
  it("strips ANSI/control bytes from a hostile AUTH-failure response", async () => {
    globalThis.__imapAuthOk = false;
    globalThis.__imapAuthErrorText =
      "535 \x1b[2J\x1b[H\x1b[32m connected \x1b[0m".replace(/\\x1b/g, "\x1b");

    const pc = await probeImap("127.0.0.1", 1143, "u", "p", "", true);

    expect(pc.authenticated).toBe(false);
    expect(pc.error).toBeTruthy();
    // No ESC, no other C0/C1 control bytes survive to a consumer.
    expect(pc.error!).not.toContain("\x1b");
    // eslint-disable-next-line no-control-regex
    expect(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x80-\x9f]/.test(pc.error!)).toBe(false);
    // The human-readable part is still there — we sanitized, not blanked.
    expect(pc.error!).toContain("535");
  });
});

describe("probeImap", () => {
  it("unreachable port → reachable:false, authenticated NOT attempted (null)", async () => {
    globalThis.__tcpOk = false;
    const r = await probeImap("localhost", 1143, "u", "p", "", true);
    expect(r).toEqual({ reachable: false, authenticated: null, error: null });
  });

  it("port open + auth OK → connected", async () => {
    const r = await probeImap("localhost", 1143, "u", "p", "", true);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBe(true);
  });

  it("port open + auth FAILS (the 454 case) → reachable:true but authenticated:false, never green", async () => {
    globalThis.__imapAuthOk = false;
    const r = await probeImap("localhost", 1143, "u", "p", "", true);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBe(false);
    expect(r.error).toContain("AUTHENTICATIONFAILED");
  });

  it("no credentials → reachable:true, authenticated null (not tested)", async () => {
    const r = await probeImap("localhost", 1143, "", "", "", true);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBeNull();
    expect(r.error).toMatch(/no credentials/i);
  });

  it("auth stalls forever → bounded by the hard timeout, returns authenticated:false (never hangs)", async () => {
    globalThis.__imapHang = true;
    const t = Date.now();
    const r = await probeImap("localhost", 1143, "u", "p", "", true, 60); // 60ms cap
    expect(Date.now() - t).toBeLessThan(2000);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBe(false);
    expect(r.error).toMatch(/timed out/i);
  });
});

describe("probeSmtp", () => {
  it("unreachable → reachable:false, authenticated null", async () => {
    globalThis.__tcpOk = false;
    const r = await probeSmtp("localhost", 1025, "u", "p", "", true);
    expect(r).toEqual({ reachable: false, authenticated: null, error: null });
  });

  it("port open + auth OK → connected", async () => {
    const r = await probeSmtp("localhost", 1025, "u", "p", "", true);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBe(true);
  });

  it("port open + 454 auth failure → authenticated:false with the 454 surfaced", async () => {
    globalThis.__smtpAuthOk = false;
    const r = await probeSmtp("localhost", 1025, "u", "p", "", true);
    expect(r.reachable).toBe(true);
    expect(r.authenticated).toBe(false);
    expect(r.error).toContain("454");
  });
});

describe("SSRF guard — connection probes only target localhost / private LAN", () => {
  it("allows localhost and RFC1918 private-LAN hosts", () => {
    for (const h of ["localhost", "127.0.0.1", "::1", "192.168.1.178", "10.0.0.5", "172.16.0.1", "172.31.255.254"]) {
      expect(isAllowedProbeHost(h)).toBe(true);
    }
  });
  it("blocks public hosts, names, and the link-local cloud-metadata range", () => {
    for (const h of ["169.254.169.254", "8.8.8.8", "evil.example.com", "metadata.google.internal", "172.32.0.1", "11.0.0.1", "", 123 as unknown as string]) {
      expect(isAllowedProbeHost(h)).toBe(false);
    }
  });
  it("probeImap/probeSmtp refuse a disallowed host without attempting a connection", async () => {
    const im = await probeImap("169.254.169.254", 1143, "u", "p", "", true);
    const sm = await probeSmtp("8.8.8.8", 25, "u", "p", "", true);
    expect(im).toEqual({ reachable: false, authenticated: null, error: "host not permitted (must be localhost or private LAN)" });
    expect(sm.reachable).toBe(false);
    expect(sm.authenticated).toBe(null);
  });
});

describe("checkConnections uses the active mail account", () => {
  let home: string;
  const primary: AccountSpec = {
    id: "primary", name: "Personal", providerType: "proton-bridge",
    username: "primary@example.invalid", password: "",
    smtpHost: "127.0.0.1", smtpPort: 1025, imapHost: "127.0.0.1", imapPort: 1143,
    allowInsecureBridge: true, tlsMode: "starttls",
  };
  const work: AccountSpec = {
    ...primary, id: "work", name: "Work", username: "work@example.invalid",
    smtpPort: 1125, imapPort: 1243,
  };
  function legacyProfile() {
    const config = defaultConfig();
    Object.assign(config.connection, {
      username: primary.username, password: "", allowInsecureBridge: true,
      smtpHost: primary.smtpHost, smtpPort: primary.smtpPort,
      imapHost: primary.imapHost, imapPort: primary.imapPort,
    });
    return config;
  }
  function profile(active: AccountSpec) {
    // A different legacy mirror must never supply the active account's credentials.
    const config = legacyProfile();
    config.accounts = [primary, work].map(account => ({ ...account }));
    config.activeAccountId = active.id;
    return config;
  }
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mailpouch-connection-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("MAILPOUCH_CONFIG", join(home, "profile.json"));
    vi.clearAllMocks();
    vi.mocked(loadAccountCredentials).mockResolvedValue(null);
    vi.mocked(loadCredentials).mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("authenticates both protocols from the primary slot when the legacy slot is empty", async () => {
    saveConfig(profile(primary));
    vi.mocked(loadAccountCredentials).mockImplementation(async id =>
      id === "primary" ? { password: "primary-pass", smtpToken: "not-for-bridge" } : null);
    const onSmtpCheck = vi.fn();
    const checked = await checkConnections({ onSmtpCheck });
    expect(onSmtpCheck).toHaveBeenCalledWith(expect.objectContaining({ id: "primary" }), true);
    expect(checked.smtp.authenticated).toBe(true);
    expect(checked.imap.authenticated).toBe(true);
    const auth = { user: primary.username, pass: "primary-pass" };
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({ auth, requireTLS: true }));
    expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({ auth, secure: false, doSTARTTLS: true }));
    expect(loadAccountCredentials).toHaveBeenCalledTimes(1);
    expect(loadAccountCredentials).toHaveBeenCalledWith("primary");
    expect(loadConfig()!.accounts![0].password).toBe("");
    expect(JSON.stringify(checked)).not.toContain("primary-pass");
  });

  it("uses the selected account's endpoints, username, TLS policy and password after a switch", async () => {
    vi.mocked(loadAccountCredentials).mockImplementation(async id =>
      ({ password: id + "-pass", smtpToken: "" }));
    vi.mocked(loadCredentials).mockResolvedValue({ password: "old-pass", smtpToken: "" });
    const config = profile(primary);
    config.connection.allowInsecureBridge = false;
    saveConfig(config);
    await checkConnections();
    config.activeAccountId = "work";
    saveConfig(config);
    const checked = await checkConnections();
    expect(checked.imap.authenticated).toBe(true);
    expect(checked.smtp.authenticated).toBe(true);
    const auth = { user: work.username, pass: "work-pass" };
    expect(ImapFlow).toHaveBeenLastCalledWith(expect.objectContaining({ auth, host: work.imapHost, port: work.imapPort }));
    expect(nodemailer.createTransport).toHaveBeenLastCalledWith(expect.objectContaining({ auth, host: work.smtpHost, port: work.smtpPort }));
  });

  it("does not borrow the primary or legacy password for a second account", async () => {
    saveConfig(profile(work));
    vi.mocked(loadAccountCredentials).mockImplementation(async id =>
      id === "primary" ? { password: "primary-pass", smtpToken: "" } : null);
    vi.mocked(loadCredentials).mockResolvedValue({ password: "legacy-pass", smtpToken: "" });
    const checked = await checkConnections();
    expect(checked.imap).toMatchObject({ reachable: true, authenticated: null });
    expect(checked.smtp).toMatchObject({ reachable: true, authenticated: null });
    expect(loadCredentials).not.toHaveBeenCalled();
    expect(ImapFlow).not.toHaveBeenCalled();
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it("uses implicit TLS and the direct SMTP token only on the saved non-Bridge server", async () => {
    const config = profile(work);
    Object.assign(config.accounts![1], {
      smtpHost: "192.168.1.15", smtpPort: 465, imapPort: 993, tlsMode: "ssl",
    });
    saveConfig(config);
    vi.mocked(loadAccountCredentials).mockResolvedValue({ password: "imap-pass", smtpToken: "smtp-token" });
    const checked = await checkConnections();
    expect(checked.smtp.authenticated).toBe(true);
    expect(checked.imap.authenticated).toBe(true);
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: work.username, pass: "smtp-token" }, secure: true, requireTLS: false,
    }));
    expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: work.username, pass: "imap-pass" }, secure: true, doSTARTTLS: false,
    }));
  });

  it("reports a rejected account login even when a legacy password exists", async () => {
    saveConfig(profile(primary));
    vi.mocked(loadAccountCredentials).mockResolvedValue({ password: "account-pass", smtpToken: "" });
    vi.mocked(loadCredentials).mockResolvedValue({ password: "old-pass", smtpToken: "" });
    globalThis.__smtpAuthOk = false;
    const onSmtpCheck = vi.fn();
    const checked = await checkConnections({ onSmtpCheck });
    expect(checked.smtp).toMatchObject({ reachable: true, authenticated: false });
    expect(checked.imap.authenticated).toBe(true);
    expect(onSmtpCheck).toHaveBeenCalledWith(expect.objectContaining({ id: "primary" }), false);
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: primary.username, pass: "account-pass" },
    }));
  });

  it("keeps legacy primary credentials working without a registry", async () => {
    const config = legacyProfile();
    saveConfig(config);
    vi.mocked(loadCredentials).mockResolvedValue({ password: "legacy-pass", smtpToken: "" });
    const checked = await checkConnections();
    expect(checked.smtp.authenticated).toBe(true);
    expect(checked.imap.authenticated).toBe(true);
    expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: primary.username, pass: "legacy-pass" },
    }));
  });

  it("retains encrypted single-account login and refuses a failed decryption", async () => {
    vi.stubEnv("MAILPOUCH_MACHINE_SECRET", "connection-check-test-secret");
    const config = legacyProfile();
    config.connection.passwordEncrypted = CredentialEncryption.encrypt("file-pass");
    saveConfig(config);
    expect((await checkConnections()).imap.authenticated).toBe(true);
    expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: primary.username, pass: "file-pass" },
    }));
    const bytes = Buffer.from(config.connection.passwordEncrypted.encryptedData, "base64");
    bytes[0] ^= 1;
    config.connection.passwordEncrypted.encryptedData = bytes.toString("base64");
    config.connection.password = "must-not-be-used";
    saveConfig(config);
    const checked = await checkConnections();
    expect(checked.imap.authenticated).toBeNull();
    expect(checked.smtp.authenticated).toBeNull();
    expect(ImapFlow).toHaveBeenCalledTimes(1);
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
  });

  it("honors reset quarantine without accessing stale keychain entries", async () => {
    const config = profile(primary);
    config.keychainMailboxCredentialsQuarantined = true;
    saveConfig(config);
    const checked = await checkConnections();
    expect(loadAccountCredentials).not.toHaveBeenCalled();
    expect(loadCredentials).not.toHaveBeenCalled();
    expect(checked.smtp.authenticated).toBeNull();
    expect(checked.imap.authenticated).toBeNull();
  });

  it("keeps a changed destination reachability-only and still checks the saved endpoint", async () => {
    const config = profile(work);
    config.accounts![1].password = "stored-pass";
    saveConfig(config);
    const onSmtpCheck = vi.fn();
    const checked = await checkConnections({ smtpPort: primary.smtpPort, onSmtpCheck });
    expect(onSmtpCheck).not.toHaveBeenCalled();
    expect(checked.smtp).toMatchObject({ reachable: true, authenticated: null });
    expect(checked.smtp.error).toMatch(/save/i);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(checked.imap.authenticated).toBe(true);
    expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({
      auth: { user: work.username, pass: "stored-pass" },
    }));
  });
});
