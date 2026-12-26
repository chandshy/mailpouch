/**
 * Module-scoped singletons for the agent system.
 *
 * The embedded server and standalone settings launcher share a profile
 * on disk, even when they are running in different processes.
 */
import { AgentGrantStore } from "./grant-store.js";
import { AgentAuditLog } from "./audit.js";
import { ServiceAccountStore } from "./service-account-store.js";
import { getConfigPath } from "../config/loader.js";
import { mkdirSync } from "fs";
import { dirname } from "path";
import { profileHomeFile } from "../utils/home-path.js";

export function openAgentServices() {
  function statePath(envName: string, basename: string): string {
    const path = profileHomeFile(envName, basename, getConfigPath());
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    return path;
  }
  const grantsPath = statePath("MAILPOUCH_AGENTS", ".mailpouch-agents.json");
  const accountsPath = statePath("MAILPOUCH_SERVICE_ACCOUNTS", ".mailpouch-service-accounts.json");
  const agentGrants = new AgentGrantStore(grantsPath);
  const agentAudit = new AgentAuditLog({ path: statePath("MAILPOUCH_AGENT_AUDIT", ".mailpouch-agent-audit.jsonl") });
  const serviceAccounts = new ServiceAccountStore(accountsPath);
  registerAgentServices(agentGrants, agentAudit, serviceAccounts);
  return { agentGrants, agentAudit, serviceAccounts, policyPaths: [getConfigPath(), grantsPath, accountsPath] };
}

let _grants: AgentGrantStore | null = null;
let _audit: AgentAuditLog | null = null;
let _serviceAccounts: ServiceAccountStore | null = null;

export function registerAgentServices(
  grants: AgentGrantStore,
  audit: AgentAuditLog,
  serviceAccounts?: ServiceAccountStore,
): void {
  _grants = grants;
  _audit = audit;
  _serviceAccounts = serviceAccounts ?? null;
}

export function getAgentGrantStore(): AgentGrantStore | null {
  return _grants;
}

export function getAgentAuditLog(): AgentAuditLog | null {
  return _audit;
}

export function getServiceAccountStore(): ServiceAccountStore | null {
  return _serviceAccounts;
}
