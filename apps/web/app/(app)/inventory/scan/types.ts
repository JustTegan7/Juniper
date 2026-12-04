import type { BuyTier } from "@evergreen/core";
import type { InventoryMatch } from "../../../../lib/services/inventory";

export type { InventoryMatch };
export type Platform = { brand: string; model: string };
export type StationSettings = {
  categories: { key: string; label: string }[];
  conditions: string[];
  defaultCondition: string;
  platformConditions: Record<string, string>;
  buyTiers: BuyTier[];
};

export const money = (c: number) => `$${(c / 100).toFixed(2)}`;
export const dollars = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));
