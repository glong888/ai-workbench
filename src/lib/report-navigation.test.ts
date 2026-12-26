import { expect, it } from "vitest";
import { loginPath } from "@/lib/navigation";
import { selectedBillMonth, usageDestination, usageSelection } from "@/lib/report-navigation";

const today = "2026-12-26";

it("preserves the selected period, account and history through navigation and login", () => {
  const path = usageDestination("-2", "month", "2024-02-29", today);
  expect(path).toBe("/ai/usage?account=-2&period=month&date=2024-02-29");
  const login = new URL(loginPath(path), "https://example.test");
  expect(login.searchParams.get("returnTo")).toBe(path);
  expect(usageSelection(new URL(path, login).searchParams, today)).toEqual({ period: "month", date: "2024-02-29" });
  expect(usageDestination("7", "week", "2024-01-01", today, "2026-12-01")).toBe("/ai/usage?account=7&date=2026-12-01");
  expect(usageDestination("", "week", today, today)).toBe("/ai/usage");
});

it("accepts valid bill months and ignores malformed or future filters", () => {
  expect(selectedBillMonth("2026-11", today)).toBe("2026-11");
  for (const month of [null, "bad", "2027-01", "2026-13", "2026-01&extra=1"]) expect(selectedBillMonth(month, today)).toBe("");
  for (const date of ["constructor", "2027-01-01", "2026-02-29", "1999-12-31", "2026-06-31"]) {
    expect(usageSelection(new URLSearchParams({ date, period: "constructor" }), today)).toEqual({ period: "week", date: "" });
  }
});
