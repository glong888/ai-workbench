import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { z } from "zod";
import {
  workbuddyReportPath,
  workbuddyReportSchema,
  workbuddyTokenPattern,
  type WorkbuddyConnectorMode,
} from "../src/lib/workbuddy-connector";
import { resolveWorkbuddyHome, scanWorkbuddyUsage, workbuddyDevice } from "../src/lib/workbuddy-scanner";

const settingsSchema = z.strictObject({
  origin: z.string().url(),
  token: z.string().regex(workbuddyTokenPattern),
  home: z.string().refine(isAbsolute).nullable(),
});
type Settings = z.infer<typeof settingsSchema>;

function targetOrigin(value: string) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("请输入 Workbench 的 HTTPS 根地址；隔离测试可用 http://127.0.0.1:端口 或 http://localhost:端口");
  }
  return url.origin;
}

function settingsPath() {
  const directory = process.env.AIW_WORKBUDDY_CONNECTOR_DIR ?? join(homedir(), ".ai-workbench-workbuddy");
  if (!isAbsolute(directory)) throw new Error("本机配对目录须为绝对路径");
  return join(directory, "local.json");
}

async function promptToken() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("请在交互式终端输入 Workbench 上报凭据");
  const mutedOutput = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const prompt = createInterface({ input: process.stdin, output: mutedOutput, terminal: true, historySize: 0 });
  process.stderr.write("粘贴 Workbench 上报凭据（输入隐藏） ");
  try {
    const value = (await prompt.question("")).trim();
    if (!workbuddyTokenPattern.test(value)) throw new Error("上报凭据格式无效（应为 aiw_wb_ 开头）");
    return value;
  } finally {
    prompt.close();
    process.stderr.write("\n");
  }
}

async function readSettings(): Promise<Settings> {
  try {
    const settings = settingsSchema.parse(JSON.parse(await readFile(settingsPath(), "utf8")));
    return { ...settings, origin: targetOrigin(settings.origin) };
  } catch {
    throw new Error("本机配对配置缺失或无效，请先运行 setup <origin>");
  }
}

function mockScan() {
  const now = Date.now();
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    rows: [{ date: today, model: "deepseek-v4.1-flash", requests: 12, inputTokens: 240_000, cachedInputTokens: 180_000, outputTokens: 12_000, reasoningOutputTokens: 2_000, totalTokens: 252_000, credits: 2.4 }],
    quota: { planLabel: "WorkBuddy 订阅（模拟）", creditsToday: 2.4, creditsWindow: 2.4, windowDays: 31, contextTokens: 88_000, contextWindow: 300_000 },
    filesScanned: 0,
    eventsScanned: 0,
    firstDate: today,
  };
}

async function buildReport(mode: WorkbuddyConnectorMode, homeOverride: string | null) {
  const device = workbuddyDevice();
  const scan = mode === "mock" ? mockScan() : await scanWorkbuddyUsage(resolveWorkbuddyHome(homeOverride ?? undefined));
  const report = workbuddyReportSchema.safeParse({
    version: 1,
    mode,
    eventId: randomUUID(),
    sampledAt: new Date().toISOString(),
    deviceId: device.deviceId,
    device: { hostname: device.hostname, platform: device.platform, appVersion: null },
    quota: scan.quota,
    usage: scan.rows,
  });
  if (!report.success) throw new Error("本机用量与上报协议不兼容，请升级本机程序");
  return { report: report.data, scan };
}

async function sync(mode: WorkbuddyConnectorMode, dryRun: boolean) {
  if (dryRun) {
    const { report, scan } = await buildReport(mode, null);
    console.log(JSON.stringify({ dryRun: true, filesScanned: scan.filesScanned, eventsScanned: scan.eventsScanned, rows: report.usage?.length ?? 0, quota: report.quota, usage: report.usage }, null, 2));
    return { status: "dry-run", rows: report.usage?.length ?? 0 };
  }
  const settings = await readSettings();
  const { report } = await buildReport(mode, settings.home);
  const response = await fetch(new URL(workbuddyReportPath, settings.origin), {
    method: "POST",
    headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json" },
    body: JSON.stringify(report),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new Error("无法连接配对的 Workbench 接收端"); });
  // HTTP 状态码就是回执；不回显服务端返回体，避免内容进入模型上下文。
  await response.body?.cancel().catch(() => {});
  if (response.status === 401) throw new Error("Workbench 上报授权已失效、被撤销或模式不匹配，请重新配对");
  if (response.status === 404) throw new Error("Workbench 接收端未启用或地址有误（需设置 AIW_WORKBUDDY_CONNECTOR_ENABLED=true）");
  if (response.status !== 200 && response.status !== 201) throw new Error(`Workbench 拒收用量快照（HTTP ${response.status}）`);
  return { status: response.status === 201 ? "stored" : "ignored", rows: report.usage?.length ?? 0 };
}

async function setup(origin: string, home: string | null) {
  const resolvedHome = resolveWorkbuddyHome(home ?? undefined);
  const settings: Settings = { origin: targetOrigin(origin), token: await promptToken(), home: resolvedHome };
  const file = settingsPath();
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(settings), { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  const preview = await scanWorkbuddyUsage(resolvedHome);
  console.log(`配对已保存：${file}`);
  console.log(`本机 WorkBuddy 数据目录：${resolvedHome}（扫描 ${preview.filesScanned} 个会话文件，命中 ${preview.eventsScanned} 条用量事件）`);
  if (!preview.rows.length) console.log("尚未在本机找到近 31 天的用量记录；用 WorkBuddy 完成一次对话后再 sync。");
  else console.log(`最近 31 天共聚合 ${preview.rows.length} 行（按天 × 模型），运行 sync 可验证上报。`);
}

async function status() {
  const settings = await readSettings().catch(() => null);
  const home = resolveWorkbuddyHome(settings?.home ?? undefined);
  const scan = await scanWorkbuddyUsage(home);
  console.log(JSON.stringify({
    home,
    paired: Boolean(settings),
    filesScanned: scan.filesScanned,
    eventsScanned: scan.eventsScanned,
    firstDate: scan.firstDate,
    rows: scan.rows.length,
    quota: scan.quota,
    topModels: scan.rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.model] = (acc[row.model] ?? 0) + row.totalTokens;
      return acc;
    }, {}),
  }, null, 2));
}

try {
  const [command, first, second, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("参数过多");
  if (command === "setup") {
    if (!first) throw new Error("用法：setup <Workbench 根地址> [WorkBuddy 数据目录]");
    await setup(first, second ?? null);
  } else if (command === "sync") {
    const mode: WorkbuddyConnectorMode = first === "mock" ? "mock" : "local";
    const dryRun = process.argv.includes("--dry-run");
    console.log(JSON.stringify(await sync(mode, dryRun)));
  } else if (command === "status") {
    await status();
  } else {
    throw new Error("用法：setup <origin> [home] | sync [mock] [--dry-run] | status");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "执行失败");
  process.exitCode = 1;
}
