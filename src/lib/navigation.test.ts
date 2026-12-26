import { expect, it } from "vitest";
import { loginPath, workbenchDestination, workbenchTitle } from "./navigation";

it("distinguishes common pages in browser tabs", () => {
  expect(workbenchTitle("/discover/rankings?tab=pricing")).toBe("订阅比价 · 爱之家");
  expect(workbenchTitle("/ai/usage?account=1&period=month")).toBe("用量分析 · 爱之家");
  expect(workbenchTitle("/finance")).toBe("订阅与账单 · 爱之家");
  expect(workbenchTitle("/team")).toBe("团队排行 · 爱之家");
  expect(workbenchTitle("/settings/system")).toBe("同步与备份 · 爱之家");
});

it("preserves workbench destinations but never redirects to login, actions or other sites", () => {
  expect(workbenchDestination("/ai/usage?account=-5&_rsc=abc")).toBe("/ai/usage?account=-5");
  expect(workbenchDestination("/settings#appearance")).toBe("/settings#appearance");
  expect(loginPath("/discover/rankings?tab=pricing")).toBe("/login?returnTo=%2Fdiscover%2Frankings%3Ftab%3Dpricing");
  for (const path of [null, ["/team"], "/login", "/api/settings", "//example.org", "https://example.org/", "/..//example.org"]) {
    expect(workbenchDestination(path)).toBe("/");
  }
});
