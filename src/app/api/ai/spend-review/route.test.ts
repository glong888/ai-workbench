import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ai/spend-review/route";
import { closeDb } from "@/db/client";
import { closeIdentity, login, setLogin } from "@/db/identity";

const origin = "http://localhost:3100";
const password = "fixture-password-only";
let dir: string;
let cookie: string;

function req(body: unknown, withCookie = true) {
  return new Request(`${origin}/api/ai/spend-review`, {
    method: "POST",
    headers: {
      origin,
      host: "localhost:3100",
      ...(withCookie ? { cookie } : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "aiw-spend-review-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  await setLogin("spend-owner", password);
  const result = await login("spend-owner", password);
  if (result.status !== "ok") throw new Error("login failed");
  cookie = `aiw_session=${result.token}`;
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("spend review amounts-hidden gate (#41)", () => {
  it("refuses to generate while amounts are hidden, without calling the AI", async () => {
    const res = await POST(req({ amountsHidden: true }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("金额隐藏中");
  });

  it("still requires login before the gate", async () => {
    const res = await POST(req({ amountsHidden: true }, false));
    expect(res.status).toBe(401);
  });
});
