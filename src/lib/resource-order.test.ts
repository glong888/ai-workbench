import { expect, it } from "vitest";
import { orderResources, readResourceOrder, resourceOrderSchema } from "./resource-order";

it("orders only current cards, ignoring archived IDs and appending new entries in default order", () => {
  const cards = ["pool:1", "local:codex", "account:1", "account:7"].map((id) => ({ id }));
  const order = readResourceOrder('["account:1","pool:5","pool:1"]');
  expect(orderResources(cards, order).map((c) => c.id)).toEqual(["account:1", "pool:1", "local:codex", "account:7"]);
  expect(orderResources(cards, []).map((c) => c.id)).toEqual(["pool:1", "local:codex", "account:1", "account:7"]);
});

it("rejects invalid or duplicate cards and falls back on malformed stored preferences", () => {
  for (const order of [["pool:0"], ["local:unknown"], ["account:5", "account:5"], ["personal name"], [1], Array.from({ length: 501 }, (_, i) => `account:${i+1}`)]) {
    expect(resourceOrderSchema.safeParse(order).success).toBe(false);
    expect(readResourceOrder(JSON.stringify(order))).toEqual([]);
  }
  expect(readResourceOrder("not-json")).toEqual([]);
});
