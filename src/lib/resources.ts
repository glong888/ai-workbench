import type { QuotaReport } from "@/lib/codex-connector";
import type { DshReport } from "@/lib/dsh-connector";
import type { PiReport } from "@/lib/pi-connector";
import type { HomeSharedQuotaSummary } from "@/lib/shared-quota";
import type { Account } from "@/lib/types";
import type { WorkbuddyReport } from "@/lib/workbuddy-connector";

export interface Resources {
  workspaceId?: number;
  resourceOrder: string[];
  accounts: Account[];
  sharedQuotas: HomeSharedQuotaSummary[];
  personalCodex: { report: QuotaReport | null } | null;
  personalWorkbuddy?: { report: WorkbuddyReport } | null;
  personalDsh?: { report: DshReport } | null;
  personalPi?: { report: PiReport } | null;
}

export const emptyResources: Resources = { accounts: [], sharedQuotas: [], personalCodex: null, resourceOrder: [] };

export function accountSample(account: Account) {
  switch (account.adapter) {
    case "sub2api": return account.sub2apiUsage;
    case "glmcoding": return account.glmCodingUsage;
    case "codex": return account.codexUsage;
    default: return account.usage;
  }
}

export const planAdapters = ["glmcoding", "opencodego", "codex"];
