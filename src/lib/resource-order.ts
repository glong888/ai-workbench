import { z } from "zod";

// Only opaque card IDs are persisted. Never use saved IDs to fetch accounts or pools.
export const resourceOrderSchema = z.array(z.string().regex(/^(?:(?:account|pool):[1-9]\d{0,15}|local:(?:codex|workbuddy|dsh|pi))$/))
  .max(500).refine((ids) => new Set(ids).size === ids.length);

export function readResourceOrder(value?: string): string[] {
  if (!value) return [];
  try {
    return resourceOrderSchema.parse(JSON.parse(value));
  } catch {
    return [];
  }
}

export function orderResources<T extends { id: string }>(cards: T[], order: string[]): T[] {
  const positions = new Map(order.map((id, index) => [id, index]));
  const rank = (item: T) => positions.get(item.id) ?? order.length;
  return order.length ? [...cards].sort((a, b) => rank(a) - rank(b)) : cards;
}
