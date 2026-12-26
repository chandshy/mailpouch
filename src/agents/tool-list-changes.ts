import { watchFile, unwatchFile } from "node:fs";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { logger } from "../utils/logger.js";

/**
 * A settings save may come from a different process. Watch the profile files
 * once while clients are subscribed. Comparing only advertised names avoids
 * notifications for call counters, audit writes or changes to another agent.
 */
export class ToolListChanges {
  private readonly sessions = new Map<Server, { previous: string; read: () => string }>();

  constructor(private readonly paths: string[]) {}

  track(server: Server, previous: string, read: () => string): void {
    if (!this.sessions.size) {
      for (const path of this.paths) watchFile(path, { persistent: false, interval: 750 }, this.refresh);
    }
    if (!this.sessions.has(server)) {
      const close = server.onclose;
      server.onclose = () => {
        this.sessions.delete(server);
        if (!this.sessions.size) for (const path of this.paths) unwatchFile(path, this.refresh);
        close?.();
      };
    }
    this.sessions.set(server, { previous, read });
  }

  readonly refresh = () => {
    for (const [server, session] of this.sessions) {
      try {
        const names = session.read();
        if (names === session.previous) continue;
        session.previous = names;
        void server.sendToolListChanged().catch(() => {
          logger.debug("Client unavailable for tool list refresh", "MCPServer");
        });
      } catch (error) {
        logger.warn("Could not refresh tool discovery", "MCPServer", error);
      }
    }
  };
}
