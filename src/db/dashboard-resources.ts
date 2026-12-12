import { getSettings, listAccounts } from "@/db/repositories";
import { readCodexConnectors, readDshConnectors, readPiConnectors, readWorkbuddyConnectors } from "@/db/identity";
import { readHomeSharedQuotas } from "@/db/shared-quota";
import { codexConnectorEnabled } from "@/lib/codex-connector";
import { dshConnectorEnabled } from "@/lib/dsh-connector";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { workbuddyConnectorEnabled } from "@/lib/workbuddy-connector";
import { readResourceOrder } from "@/lib/resource-order";
import type { Resources } from "@/lib/resources";
import { workspaceId } from "@/lib/workspace";

export function readDashboardResources(includeUnpairedCodex = false): Resources {
  const userId = workspaceId();
  const codex = codexConnectorEnabled() ? readCodexConnectors(userId).find(({ mode }) => mode === "local") : null;
  const waitingForCodex = codex?.expiresAt && Date.parse(codex.expiresAt) > Date.now();
  const workbuddy = workbuddyConnectorEnabled() && readWorkbuddyConnectors(userId).find(({ mode }) => mode === "local")?.report;
  const dsh = dshConnectorEnabled() && readDshConnectors(userId).find(({ mode }) => mode === "local")?.report;
  const pi = piConnectorEnabled() && readPiConnectors(userId).find(({ mode }) => mode === "local")?.report;
  return {
    workspaceId: userId,
    accounts: listAccounts(),
    resourceOrder: readResourceOrder(getSettings().resourceOrder),
    sharedQuotas: readHomeSharedQuotas(userId),
    personalCodex: codex && (includeUnpairedCodex || codex.report || waitingForCodex) ? { report: codex.report } : null,
    personalWorkbuddy: workbuddy ? { report: workbuddy } : null,
    personalDsh: dsh ? { report: dsh } : null,
    personalPi: pi ? { report: pi } : null,
  };
}
