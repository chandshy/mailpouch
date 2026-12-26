import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_E2E_STATUS_CONTEXT,
  BRIDGE_E2E_WAIVER_MARKER,
  REQUIRED_RELEASE_WORKFLOWS,
  classifyBridgeStatus,
  postCommitStatus,
  releaseNotesWaiveBridgeE2E,
  requireSuccessfulBridgeStatus,
  requireSuccessfulWorkflowRun,
} from "../scripts/lib/release-attestations.mjs";

describe("Bridge status reporting", () => {
  it("repeats the identical status after a dropped idle connection", async () => {
    const request = { method: "POST", body: JSON.stringify({ state: "success" }) };
    const send = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed", { cause: { code: "UND_ERR_INFO" } }))
      .mockResolvedValueOnce(new Response("{}"));
    await postCommitStatus("https://example.invalid/status", request, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it("propagates HTTP errors, unexpected failures and persistent connection failures", async () => {
    const denied = vi.fn().mockResolvedValue(new Response("denied", { status: 403 }));
    await expect(postCommitStatus("test", {}, denied)).rejects.toThrow("403");
    expect(denied).toHaveBeenCalledTimes(1);
    const failed = vi.fn().mockRejectedValue(new Error("failed"));
    await expect(postCommitStatus("test", {}, failed)).rejects.toThrow("failed");
    expect(failed).toHaveBeenCalledTimes(1);
    const disconnected = vi.fn().mockRejectedValue(new TypeError("lost", { cause: { code: "ECONNRESET" } }));
    await expect(postCommitStatus("test", {}, disconnected)).rejects.toThrow("lost");
    expect(disconnected).toHaveBeenCalledTimes(2);
  });
});

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const WORKFLOW = REQUIRED_RELEASE_WORKFLOWS[0]!;

function workflowRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 10,
    run_number: 10,
    run_attempt: 1,
    head_sha: SHA,
    status: "completed",
    conclusion: "success",
    html_url: "https://github.test/actions/runs/10",
    ...overrides,
  };
}

function commitStatus(overrides: Record<string, unknown> = {}) {
  return {
    id: 10,
    context: BRIDGE_E2E_STATUS_CONTEXT,
    state: "success",
    target_url: "https://github.test/commit/a",
    description: "passed",
    ...overrides,
  };
}

describe("release exact-SHA attestations", () => {
  it("accepts successful hosted and Bridge evidence for the release commit", () => {
    expect(requireSuccessfulWorkflowRun({
      expectedSha: SHA,
      workflow: WORKFLOW,
      runs: [workflowRun()],
    })).toMatchObject({ id: 10, runNumber: 10, runAttempt: 1 });

    expect(requireSuccessfulBridgeStatus({
      expectedSha: SHA,
      combinedStatus: { sha: SHA, statuses: [commitStatus()] },
    })).toMatchObject({ id: 10, description: "passed" });
  });

  it("does not let an older workflow success mask a newer unfinished or failed run", () => {
    const oldSuccess = workflowRun({ id: 10, run_number: 10 });
    const newRunning = workflowRun({
      id: 11,
      run_number: 11,
      status: "in_progress",
      conclusion: null,
    });
    expect(() => requireSuccessfulWorkflowRun({
      expectedSha: SHA,
      workflow: WORKFLOW,
      runs: [oldSuccess, newRunning],
    })).toThrow(/in_progress\/null/);

    const newFailure = workflowRun({
      id: 12,
      run_number: 12,
      status: "completed",
      conclusion: "failure",
    });
    expect(() => requireSuccessfulWorkflowRun({
      expectedSha: SHA,
      workflow: WORKFLOW,
      runs: [newFailure, oldSuccess],
    })).toThrow(/completed\/failure/);
  });

  it("rejects hosted evidence that is absent or belongs to another commit", () => {
    expect(() => requireSuccessfulWorkflowRun({
      expectedSha: SHA,
      workflow: WORKFLOW,
      runs: [workflowRun({ head_sha: OTHER_SHA })],
    })).toThrow(/no run for release commit/);
    expect(() => requireSuccessfulWorkflowRun({
      expectedSha: SHA,
      workflow: WORKFLOW,
      runs: [],
    })).toThrow(/no run for release commit/);
  });

  it("does not let an older Bridge success mask a newer failure or pending run", () => {
    const oldSuccess = commitStatus({ id: 10, state: "success" });
    for (const state of ["failure", "pending", "error"]) {
      expect(() => requireSuccessfulBridgeStatus({
        expectedSha: SHA,
        combinedStatus: {
          sha: SHA,
          statuses: [commitStatus({ id: 11, state }), oldSuccess],
        },
      })).toThrow(new RegExp(`is ${state}`));
    }
  });

  it("rejects a missing Bridge context and a status response for another SHA", () => {
    expect(() => requireSuccessfulBridgeStatus({
      expectedSha: SHA,
      combinedStatus: { sha: SHA, statuses: [commitStatus({ context: "other/check" })] },
    })).toThrow(/Missing mailpouch\/proton-bridge-e2e/);
    expect(() => requireSuccessfulBridgeStatus({
      expectedSha: SHA,
      combinedStatus: { sha: OTHER_SHA, statuses: [commitStatus()] },
    })).toThrow(/not release commit/);
  });

  it("reads the Bridge waiver only from an explicit release-notes marker", () => {
    expect(releaseNotesWaiveBridgeE2E(`## 4.0.1\n\n${BRIDGE_E2E_WAIVER_MARKER}\n`)).toBe(true);
    expect(releaseNotesWaiveBridgeE2E("[BRIDGE-E2E : WAIVED]")).toBe(true); // case/space tolerant
    // Absence, and prose merely discussing the gate, must NOT waive it.
    expect(releaseNotesWaiveBridgeE2E("## 4.0.1\n\nRoutine bugfix release.\n")).toBe(false);
    expect(releaseNotesWaiveBridgeE2E("bridge-e2e: waived")).toBe(false); // no brackets
    expect(releaseNotesWaiveBridgeE2E("we did not waive bridge-e2e for this one")).toBe(false);
    expect(releaseNotesWaiveBridgeE2E(undefined)).toBe(false);
    expect(releaseNotesWaiveBridgeE2E(null)).toBe(false);
  });

  it("separates absent Bridge evidence from failed Bridge evidence", () => {
    const at = (state: string) => classifyBridgeStatus({
      expectedSha: SHA,
      combinedStatus: { sha: SHA, statuses: [commitStatus({ state })] },
    });
    expect(at("success").kind).toBe("success");
    expect(at("failure")).toMatchObject({ kind: "failed", state: "failure" });
    expect(at("error")).toMatchObject({ kind: "failed", state: "error" });
    // Pending is not evidence the bytes work, but it is not evidence they are
    // broken either — a waiver may still cover it.
    expect(at("pending")).toMatchObject({ kind: "absent", state: "pending" });
    expect(classifyBridgeStatus({
      expectedSha: SHA,
      combinedStatus: { sha: SHA, statuses: [commitStatus({ context: "other/check" })] },
    })).toEqual({ kind: "absent" });
  });

  it("never lets a waiver suppress a FAILED Bridge run, only an absent one", () => {
    const checker = readFileSync("scripts/check-release-attestations.mjs", "utf8");
    // The status must be fetched before the waiver is consulted. Returning early
    // on the waiver — the pre-4.0.1 shape — let a red Bridge run publish exactly
    // as easily as an unrun one, contradicting the documented guarantee.
    const statusFetch = checker.indexOf("classifyBridgeStatus({");
    const waiverBranch = checker.indexOf('release-attestation WAIVED');
    expect(statusFetch).toBeGreaterThan(-1);
    expect(statusFetch).toBeLessThan(waiverBranch);
    expect(checker).toContain('verdict.kind === "failed"');
    expect(checker).toContain("a waiver cannot suppress a failed Bridge run");
  });

  it("gives the release trigger a waiver channel so a waived release stops failing after publish", () => {
    const workflow = readFileSync(".github/workflows/publish.yml", "utf8");
    // Release bodies are attacker-influencable: they must reach the checker as
    // env, never interpolated into a run script.
    expect(workflow).toContain("MAILPOUCH_RELEASE_BODY: ${{ github.event.release.body }}");
    expect(workflow).not.toMatch(/run:[^\n]*github\.event\.release\.body/);
  });

  it("wires the publish gate to hosted workflows, Bridge status, and tagged-release checks", () => {
    const workflow = readFileSync(".github/workflows/publish.yml", "utf8");
    const checker = readFileSync("scripts/check-release-attestations.mjs", "utf8");
    const attester = readFileSync("scripts/attest-bridge-e2e.mjs", "utf8");

    expect(workflow).toContain("actions: read");
    expect(workflow).toContain("statuses: read");
    expect(workflow).toContain('node scripts/check-release-attestations.mjs "$COMMIT_SHA"');
    expect(workflow).toContain("COMMIT_SHA: ${{ steps.release_ref.outputs.commit_sha }}");
    expect(workflow).toContain("npm run preship:fast");
    expect(workflow).toContain("npm run build:clean");
    expect(workflow).toContain('CHECK_CHANGELOG_BODY: "1"');

    expect(checker).toContain("for (const workflow of REQUIRED_RELEASE_WORKFLOWS)");
    expect(REQUIRED_RELEASE_WORKFLOWS.map(item => item.id)).toEqual(["ci.yml", "preship.yml"]);
    const pending = attester.indexOf('await postStatus("pending"');
    const cleanInstall = attester.indexOf('["ci", "--ignore-scripts"]');
    const nativeRebuild = attester.indexOf(
      '["rebuild", "better-sqlite3", "@napi-rs/keyring"]',
    );
    const typecheck = attester.indexOf('runRequiredNpmScript("typecheck"');
    const cleanBuild = attester.indexOf('runRequiredNpmScript("build:clean"');
    const bridgeE2e = attester.indexOf('runRequiredNpmScript("test:e2e:bridge"');

    expect(pending).toBeGreaterThan(-1);
    expect(cleanInstall).toBeGreaterThan(pending);
    expect(nativeRebuild).toBeGreaterThan(cleanInstall);
    expect(typecheck).toBeGreaterThan(nativeRebuild);
    expect(cleanBuild).toBeGreaterThan(typecheck);
    expect(bridgeE2e).toBeGreaterThan(cleanBuild);
    expect(attester).toContain("env: childEnv");
    expect(attester).toContain("delete childEnv[name]");
    for (const secret of [
      "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "NODE_AUTH_TOKEN",
      "NPM_TOKEN",
    ]) expect(attester).toContain(`"${secret}"`);
    expect(attester).toContain('runRequiredNpmScript("typecheck"');
    expect(attester).toContain('runRequiredNpmScript("build:clean"');
    expect(attester.indexOf('runRequiredNpmScript("build:clean"'))
      .toBeLessThan(attester.indexOf('runRequiredNpmScript("test:e2e:bridge"'));
  });
});
