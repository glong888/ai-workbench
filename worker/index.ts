import { closeDb } from "@/db/client";
import { closeIdentity } from "@/db/identity";
import { syncAiRadar } from "@/lib/ai-radar-sync";
import { syncNewsFeeds } from "@/lib/news-sync";
import { createWorkerLoop } from "@/lib/sync/worker-loop";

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

console.log("AI Workbench worker started; request poll interval: 5s");
const timer = setInterval(() => void runTick(), 5_000);

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  console.log(`AI Workbench worker shutting down (${signal})...`);
  if (inFlight) {
    await Promise.race([
      inFlight,
      new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
    ]);
  }
  closeDb();
  closeIdentity();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await runTick();
