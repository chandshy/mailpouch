/** GreenMail-only attachment isolation; never run against Proton Bridge. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { bridgeConfigAvailable, startE2E, type E2EHarness } from "../mcp-client.js";
import * as docker from "../support/docker.js";
import { TEST_USER, TEST_USER_BOB } from "../support/docker.js";

// Fetch actual delivered MIME by unique subject, not the sender's success flag
// or mailbox order. Check decoded bytes, not just Content-Disposition headers.
async function received(user: typeof TEST_USER | typeof TEST_USER_BOB, subject: string) {
  const client = new ImapFlow({
    host: docker.GREENMAIL_HOST, port: docker.GREENMAIL_IMAP_PORT, secure: false,
    auth: { user: user.username, pass: user.password }, logger: false,
  });
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const uids = await client.search({ subject }, { uid: true });
        if (uids && uids.length) {
          expect(uids).toHaveLength(1);
          const msg = await client.fetchOne(String(uids[0]), { source: true }, { uid: true });
          if (!msg || !msg.source) throw new Error(`Missing MIME for ${subject}`);
          const parsed = await simpleParser(msg.source);
          expect(parsed.subject).toBe(subject);
          return parsed;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`GreenMail did not deliver ${subject}`);
    } finally { lock.release(); }
  } finally { await client.logout(); }
}

function attachmentSummary(message: Awaited<ReturnType<typeof received>>) {
  return message.attachments.map((a) => ({ filename: a.filename, bytes: a.content.toString("hex") }));
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2QAAAAASUVORK5CYII=";

describe.skipIf(bridgeConfigAvailable())("GreenMail attachment isolation", () => {
  let h: E2EHarness;
  beforeAll(async () => {
    await docker.restart();
    h = await startE2E({ mode: "greenmail", user: TEST_USER });
  });
  afterAll(async () => { if (h) await h.close(); });

  it("isolates attachments across sequential send_email calls and recipients", async () => {
    const id = randomUUID();
    const a = Buffer.from([0x00, 0x41, 0xff]);
    const c = Buffer.from([0x00, 0x43, 0xfe]);
    const send = async (to: string, subject: string, attachments?: unknown[]) => {
      const result = h.json<{ success: boolean; error?: string }>(await h.call("send_email", {
        to, subject, body: subject, ...(attachments === undefined ? {} : { attachments }),
      }));
      expect(result.success, result.error).toBe(true);
    };
    // One harness/MCP child, one sender, no resets or transport reconfiguration.
    await send(TEST_USER_BOB.email, `${id}-a`, [{ filename: "a.bin", content: a.toString("base64"), contentType: "application/octet-stream" }]);
    await send(TEST_USER.email, `${id}-b`); // deliberately omit attachments
    await send(TEST_USER_BOB.email, `${id}-c`, [{ filename: "c.bin", content: c.toString("base64"), contentType: "application/octet-stream" }]);
    const first = await received(TEST_USER_BOB, `${id}-a`);
    const second = await received(TEST_USER, `${id}-b`);
    const third = await received(TEST_USER_BOB, `${id}-c`);
    expect(attachmentSummary(first)).toEqual([{ filename: "a.bin", bytes: a.toString("hex") }]);
    expect(attachmentSummary(second)).toEqual([]);
    expect(attachmentSummary(third)).toEqual([{ filename: "c.bin", bytes: c.toString("hex") }]);
    expect(second.text).toContain(`${id}-b`);
  });

  it("does not mutate shared Nodemailer defaults when converting inline images (GHSA-w5r8-mmxv-957g)", async () => {
    // Dependency sentinel: intentionally opt into the upstream trigger, which
    // MailPouch itself does NOT enable. Keep its production pool limits.
    const id = randomUUID();
    const logo = { filename: "logo.txt", content: "fixture-logo" };
    const defaults = { attachments: [logo] };
    const transport = nodemailer.createTransport({
      host: docker.GREENMAIL_HOST, port: docker.GREENMAIL_SMTP_PORT,
      secure: false, auth: { user: TEST_USER.username, pass: TEST_USER.password },
      pool: true, maxConnections: 5, maxMessages: 1, maxRequeues: 0,
      attachDataUrls: true,
    }, defaults);
    try {
      await transport.sendMail({ from: TEST_USER.email, to: TEST_USER_BOB.email, subject: `${id}-inline`, html: `<img src="data:image/png;base64,${png}">` });
      await transport.sendMail({ from: TEST_USER.email, to: TEST_USER.email, subject: `${id}-plain`, text: "no inline image" });
      const first = await received(TEST_USER_BOB, `${id}-inline`);
      const second = await received(TEST_USER, `${id}-plain`);
      expect(first.attachments).toHaveLength(2);
      expect(first.attachments.some((a) => a.contentType === "image/png" && a.content.equals(Buffer.from(png, "base64")))).toBe(true);
      expect(attachmentSummary(second)).toEqual([{ filename: "logo.txt", bytes: Buffer.from("fixture-logo").toString("hex") }]);
      expect(defaults.attachments).toEqual([{ filename: "logo.txt", content: "fixture-logo" }]);
    } finally { transport.close(); }
  });
});
