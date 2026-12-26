import { withWorkspace } from "@/lib/auth";
import { workspaceSyncStatus } from "@/lib/sync/worker-status";

export const GET = withWorkspace(() => Response.json(workspaceSyncStatus(), {
  headers: { "Cache-Control": "private, no-store" },
}));
