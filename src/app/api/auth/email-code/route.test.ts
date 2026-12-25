import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeIdentity, issueEmailVerificationCode, setLogin, updateMemberProfile, verifyUserEmailCode } from "@/db/identity";
import * as email from "@/lib/email";
import { POST } from "./route";

const deferred = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", async (load) => ({
  ...await load<typeof import("next/server")>(),
  after: (task: () => Promise<void>) => { deferred.push(task); },
}));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aiw-email-code-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  deferred.length = 0;
});

afterEach(() => {
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("answers registered and unknown emails identically, even when delivery fails", async () => {
  const userId = await setLogin("alice", "secret123");
  updateMemberProfile(userId, { notificationEmail: "alice@example.com" });
  const issued = issueEmailVerificationCode({ email: "alice@example.com", purpose: "verify", userId });
  if (issued.status !== "ok") throw new Error("fixture code was not issued");
  expect(verifyUserEmailCode(userId, "alice@example.com", issued.code).status).toBe("ok");

  vi.spyOn(email, "isEmailDeliveryConfigured").mockReturnValue(true);
  const send = vi.spyOn(email, "sendVerificationCodeEmail").mockRejectedValue(new Error("SMTP down"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ask = async (address: string) => {
    const origin = "http://localhost:3100";
    const response = await POST(new Request(`${origin}/api/auth/email-code`, {
      method: "POST",
      headers: { origin, host: "localhost:3100", "content-type": "application/json" },
      body: JSON.stringify({ email: address }),
    }));
    return { status: response.status, body: await response.json() };
  };

  const known = await ask("alice@example.com");
  expect(send).not.toHaveBeenCalled(); // nothing is sent until the response is out
  const unknown = await ask("nobody@example.com");
  expect(known).toEqual(unknown);
  expect(known.status).toBe(200);

  expect(deferred).toHaveLength(1);
  await deferred[0]();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "alice@example.com", purpose: "login" }));
  expect(JSON.stringify(log.mock.calls)).not.toContain("alice");
});
