import { expect, it } from "vitest";
import { loginPath, workbenchDestination } from "./navigation";

it("preserves workbench destinations but never redirects to login, actions or other sites", () => {
  expect(workbenchDestination("/ai/usage?account=-5&_rsc=abc")).toBe("/ai/usage?account=-5");
  expect(workbenchDestination("/settings#appearance")).toBe("/settings#appearance");
  expect(loginPath("/discover/rankings?tab=pricing")).toBe("/login?returnTo=%2Fdiscover%2Frankings%3Ftab%3Dpricing");
  for (const path of [null, ["/team"], "/login", "/api/settings", "//example.org", "https://example.org/", "/..//example.org"]) {
    expect(workbenchDestination(path)).toBe("/");
  }
});
