/**
 * search.e2e — coverage for search_emails (IMAP server search) and the FTS
 * tools (fts_search / fts_rebuild / fts_status).
 *
 * Greenmail's IMAP SEARCH supports the standard criteria; we exercise the
 * common subset. FTS tools operate on the local cache, so we seed + sync
 * before any FTS assertions.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bridgeConfigAvailable, startE2E, type E2EHarness } from "../mcp-client.js";
import * as docker from "../support/docker.js";
import {
  PROMO_CREDIT_KARMA,
  RELEASE_NVIDIA,
} from "../fixtures/seed-data.js";

type SearchEmail = { subject: string };

/** Bridge accepts APPEND before its live IMAP search index necessarily sees
 * the message. Poll only the exact positive assertion predicate and retain the
 * last authoritative tool result for a useful failure. Negative searches are
 * intentionally not retried. */
async function waitForSearchMatch(
  h: E2EHarness,
  args: Record<string, unknown>,
  matches: (email: SearchEmail) => boolean,
  timeoutMs = bridgeConfigAvailable() ? 30_000 : 5_000,
): Promise<SearchEmail[]> {
  const deadline = Date.now() + timeoutMs;
  let emails: SearchEmail[] = [];
  do {
    const result = h.json<{ emails: SearchEmail[] }>(await h.call("search_emails", args));
    emails = result.emails;
    if (emails.some(matches)) return emails;
    const remainingMs = deadline - Date.now();
    if (remainingMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, remainingMs)));
    }
  } while (Date.now() < deadline);
  return emails;
}

describe("search.e2e", () => {
  let h: E2EHarness;

  beforeAll(async () => {
    if (!bridgeConfigAvailable()) await docker.restart();
    h = await startE2E();
  });

  afterAll(async () => {
    if (h) await h.close();
  });

  beforeEach(async () => {
    await h.resetState();
    await h.call("clear_cache");
    await h.call("sync_emails", { folder: "INBOX", limit: 20 });
  });

  describe("search_emails", () => {
    it("finds seeded INBOX messages by subject substring", async () => {
      const needle = h.runToken ?? `greenmail-${Date.now()}`;
      await h.imap.appendSeed("INBOX", {
        ...PROMO_CREDIT_KARMA,
        subject: `${needle} credit search probe`,
      });
      const emails = await waitForSearchMatch(
        h,
        { folder: "INBOX", subject: needle },
        (email) => email.subject.includes(needle),
      );
      expect(emails.some((email) => email.subject.includes(needle))).toBe(true);
    });

    it("returns empty for a subject that doesn't match", async () => {
      const needle = `absent-${h.runToken ?? Date.now()}-xyzqv`;
      const result = h.json<{ emails: unknown[] }>(
        await h.call("search_emails", { folder: "INBOX", subject: needle })
      );
      expect(result.emails.length).toBe(0);
    });

    // Greenmail's IMAP SEARCH FROM uses substring matching but its tokenization
    // differs from Bridge/Dovecot in some cases. Bridge-validated.
    it.runIf(bridgeConfigAvailable())("finds messages by from address — bridge-only", async () => {
      const subject = `${h.runToken} bridge from search probe`;
      await h.imap.appendSeed("INBOX", { ...RELEASE_NVIDIA, subject });
      const emails = await waitForSearchMatch(
        h,
        { folder: "INBOX", from: "nvidia.com" },
        (email) => email.subject === subject,
      );
      expect(emails.some((email) => email.subject === subject)).toBe(true);
    });
  });

  describe("fts_status", () => {
    it("returns the FTS index health metadata", async () => {
      const result = h.json<Record<string, unknown>>(await h.call("fts_status"));
      expect(result).toBeTypeOf("object");
    });
  });

  describe("fts_search", () => {
    it.skipIf(bridgeConfigAvailable())("evicts only confirmed Inbox moves from the index (#386)", async () => {
      await h.imap.createMailbox("Archive");
      await h.imap.createMailbox("Sent");
      const query = `archiveprobe${Date.now()}`;
      const ids: string[] = [];
      for (const i of [1, 2, 3]) {
        const uid = await h.imap.appendSeed("INBOX", {
          ...PROMO_CREDIT_KARMA,
          subject: `${query} message ${i}`,
          messageId: `${query}-${i}`,
        });
        ids.push(String(uid));
      }

      // GreenMail can miss EXISTS updates from the fixture connection.
      // Select Sent first so the rebuild reselects INBOX with a fresh count.
      h.json(await h.call("get_emails", { folder: "Sent", limit: 1 }));
      h.json(await h.call("clear_cache"));
      h.json(await h.call("fts_rebuild"));
      const inboxHits = async () => {
        const { hits } = h.json<{ hits: { id: string }[] }>(
          await h.call("fts_search", { query, folder: "INBOX" }),
        );
        return hits.map(hit => hit.id).sort();
      };
      expect(await inboxHits()).toEqual([...ids].sort());

      h.json(await h.call("archive_email", { emailId: ids[0], sourceFolder: "INBOX" }));
      expect(await h.imap.uidExists("INBOX", Number(ids[0]))).toBe(false);
      expect(await inboxHits()).toEqual(ids.slice(1).sort());

      const missing = await h.provenMissingUid("INBOX");
      const moved = h.json<{ success: number; failed: number }>(
        await h.call("bulk_move_emails", {
          emailIds: [ids[1], missing], sourceFolder: "INBOX", targetFolder: "Archive",
        }),
      );
      expect(moved).toMatchObject({ success: 1, failed: 1 });
      expect(await h.imap.searchSubject("Archive", query)).toHaveLength(2);
      expect(await h.imap.uidExists("INBOX", Number(ids[2]))).toBe(true);
      expect(await inboxHits()).toEqual([ids[2]]);
    });

    it("returns a hits envelope even when the index is empty", async () => {
      const result = h.json<{ hits: unknown[] }>(
        // This assertion checks the response envelope, not ownership lookup.
        // A raw mpE2E UUID contains '-' operators in FTS5 query syntax, so use
        // a deliberately syntax-safe term even when the live index is empty.
        await h.call("fts_search", { query: "credit", limit: 10 })
      );
      expect(Array.isArray(result.hits)).toBe(true);
    });
  });
});
