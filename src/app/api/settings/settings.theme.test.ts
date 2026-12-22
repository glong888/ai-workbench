import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readSettings, PATCH as saveSettings } from "@/app/api/settings/route";
import { closeDb } from "@/db/client";
import { closeIdentity, login, setLogin } from "@/db/identity";

const origin = "http://localhost:3100";
const password = "fixture-password-only";
let dir: string;
let cookie: string;

function req(method: string, body?: unknown, options: { cookie?: string; origin?: string } = {}) {
  return new Request(`${origin}/api/settings`, {
    method,
    headers: {
      origin: options.origin ?? origin,
      host: "localhost:3100",
      cookie: options.cookie ?? cookie,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function cookieFor(username: string) {
  const result = await login(username, password);
  if (result.status !== "ok") throw new Error("login failed");
  return `aiw_session=${result.token}`;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "aiw-settings-theme-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  await setLogin("theme-owner", password);
  cookie = await cookieFor("theme-owner");
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("settings theme preference (#41)", () => {
  it("saves classic/black-orange per account and returns it from GET", async () => {
    const saved = await saveSettings(req("PATCH", { theme: "black-orange" }));
    expect(saved.status).toBe(200);
    expect((await saved.json()).settings.theme).toBe("black-orange");

    const read = await readSettings(req("GET"));
    expect(read.status).toBe(200);
    expect((await read.json()).settings.theme).toBe("black-orange");

    const back = await saveSettings(req("PATCH", { theme: "classic" }));
    expect(back.status).toBe(200);
    expect((await (await readSettings(req("GET"))).json()).settings.theme).toBe("classic");
  });

  it("does not leak the theme preference to another account", async () => {
    await saveSettings(req("PATCH", { theme: "black-orange" }));
    await setLogin("theme-guest", password);
    const guest = await cookieFor("theme-guest");
    const read = await readSettings(req("GET", undefined, { cookie: guest }));
    expect(read.status).toBe(200);
    expect((await read.json()).settings.theme).toBeUndefined();
  });

  it("accepts liquid-glass since #42 and still rejects unknown themes", async () => {
    expect((await saveSettings(req("PATCH", { theme: "liquid-glass" }))).status).toBe(200);
    expect((await (await readSettings(req("GET"))).json()).settings.theme).toBe("liquid-glass");
    expect((await saveSettings(req("PATCH", { theme: "neon" }))).status).toBe(400);
    expect((await saveSettings(req("PATCH", { theme: "liquid-glass", extra: true }))).status).toBe(400);
    // 拒绝的写入不应覆盖已保存主题。
    expect((await (await readSettings(req("GET"))).json()).settings.theme).toBe("liquid-glass");
  });

  it("keeps same-origin and login checks for theme writes", async () => {
    expect((await saveSettings(req("PATCH", { theme: "black-orange" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await saveSettings(req("PATCH", { theme: "black-orange" }, { cookie: "" }))).status).toBe(401);
  });
});
