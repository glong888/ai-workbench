import { closeDb } from "@/db/client";
import { closeIdentity } from "@/db/identity";
import { syncAiRadar } from "@/lib/ai-radar-sync";
import { syncNewsFeeds } from "@/lib/news-sync";
import { createWorkerLoop } from "@/lib/sync/worker-loop";
import { recordWorkerHeartbeat, WORKER_POLL_MS } from "@/lib/sync/worker-status";

let shuttingDown = false;
let inFlight: Promise<void> | null = null;
const loop = createWorkerLoop({
  isShuttingDown: () => shuttingDown,
  syncNews: () => syncNewsFeeds(),
  syncRadar: scope => syncAiRadar(scope),
});

function runTick(): Promise<void> {
  if (shuttingDown || inFlight) return inFlight ?? Promise.resolve();
  const promise = loop.tick()
    .catch((error) => console.error("worker tick failed", error))
    .finally(() => {
      if (inFlight === promise) inFlight = null;
    });
  inFlight = promise;
  return promise;
}

// Automatic syncs and feeds can keep a tick busy for minutes; manual refreshes must not wait for them.
function heartbeat() {
  try { recordWorkerHeartbeat(); }
  catch (error) { console.error("worker heartbeat failed", error); }
}

function poll(): void {
  if (shuttingDown) return;
  heartbeat();
  if (!inFlight) return void runTick();
  void loop.drainRequests().catch((error) => console.error("worker manual requests failed", error));
}

console.log("AI Workbench worker started; request poll interval: 5s");
heartbeat();
const timer = setInterval(poll, WORKER_POLL_MS);

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  console.log(`AI Workbench worker shutting down (${signal})...`);
  await Promise.race([
    Promise.all([inFlight, loop.waitForManualRequests()]),
    new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
  ]);
  closeDb();
  closeIdentity();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await runTick();
