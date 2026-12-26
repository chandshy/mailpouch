import { describe, expect, it, vi } from "vitest";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ToolListChanges } from "./tool-list-changes.js";

describe("per-client tool list notifications", () => {
  it("announces a changed list only to the affected session, once, and releases closed sessions", () => {
    const changes = new ToolListChanges([]);
    const closed = vi.fn();
    const one = { sendToolListChanged: vi.fn().mockResolvedValue(undefined), onclose: closed } as unknown as Server;
    const two = { sendToolListChanged: vi.fn().mockResolvedValue(undefined) } as unknown as Server;
    const first = vi.fn(() => "setup_status");
    const second = vi.fn(() => "setup_status");
    changes.track(one, "setup_status", first);
    changes.track(two, "setup_status", second);
    changes.refresh();
    expect(one.sendToolListChanged).not.toHaveBeenCalled();
    first.mockReturnValue("setup_status,get_emails");
    changes.refresh();
    changes.refresh();
    expect(one.sendToolListChanged).toHaveBeenCalledTimes(1);
    expect(two.sendToolListChanged).not.toHaveBeenCalled();
    changes.track(one, "setup_status,get_emails", first);
    one.onclose?.();
    expect(closed).toHaveBeenCalledTimes(1);
    first.mockReturnValue("setup_status");
    second.mockReturnValue("setup_status,get_thread");
    changes.refresh();
    expect(first).toHaveBeenCalledTimes(3);
    expect(two.sendToolListChanged).toHaveBeenCalledTimes(1);
    two.onclose?.();
    changes.refresh();
    expect(second).toHaveBeenCalledTimes(4);
  });
});
