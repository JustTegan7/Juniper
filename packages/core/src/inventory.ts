import { z } from "zod";

/**
 * Inventory intake rules for stores that buy in used goods (first client: ReLoved Gaming).
 * Pure functions only. The scan station, label printing and eBay listing all read from here.
 */

/** One kind of stock (Game, Console, Accessory...). Its SKU code goes in every barcode minted for it. */
export const inventoryCategorySchema = z.object({
  key: z.string().trim().min(1).max(30).regex(/^[a-z0-9_-]+$/, "Category keys use lowercase letters, numbers, dashes and underscores"),
  label: z.string().trim().min(1).max(40),
  skuCode: z.string().trim().min(1).max(4).regex(/^[A-Z0-9]+$/, "SKU codes are capital letters and numbers"),
  /** eBay leaf category id used when this kind of item is listed. Empty means it is never listed. */
  ebayCategoryId: z.string().trim().max(20).regex(/^\d*$/, "eBay category ids are numbers").default(""),
});
export type InventoryCategory = z.infer<typeof inventoryCategorySchema>;

/** Trade-in offer: values from `minCents` up to the next tier's `minCents` are bought at `ratePercent`. */
export const buyTierSchema = z.object({
  minCents: z.number().int().min(0),
  ratePercent: z.number().min(0).max(100),
});
export type BuyTier = z.infer<typeof buyTierSchema>;

export const DEFAULT_INVENTORY_CATEGORY: InventoryCategory = { key: "item", label: "Item", skuCode: "I", ebayCategoryId: "" };

export const inventorySettingsSchema = z
  .object({
    /** Goes in front of every minted SKU ("RG" gives RG-G-000037). Empty gives G-000037. */
    skuPrefix: z.string().trim().max(6).regex(/^[A-Z0-9]*$/, "The SKU prefix is capital letters and numbers").default(""),
    categories: z.array(inventoryCategorySchema).min(1).max(12).default([DEFAULT_INVENTORY_CATEGORY]),
    /** Condition choices on the scan station, in order. */
    conditions: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
    /** Condition a new item starts with when its platform has no entry in platformConditions. */
    defaultCondition: z.string().trim().max(30).default(""),
    /** Lowercased platform name to the condition its items usually arrive in ("game boy" to "Loose"). */
    platformConditions: z.record(z.string(), z.string().max(30)).default({}),
    /** Empty means no buy price is suggested. */
    buyTiers: z.array(buyTierSchema).max(12).default([]),
    /** Last line of every eBay listing description. Empty uses "Sold by <business name>." */
    listingFooter: z.string().trim().max(500).default(""),
  })
  .prefault({});
export type InventorySettings = z.infer<typeof inventorySettingsSchema>;

/** A retail UPC or EAN is a run of 8 to 14 digits. Anything else typed at the scan station is a SKU or a title. */
export function looksLikeUpc(code: string): boolean {
  return /^\d{8,14}$/.test(code.trim());
}

/** "RG", "G", 37 to "RG-G-000037". The number comes from the business's SKU counter, so it is never reused. */
export function formatSku(prefix: string, code: string, n: number): string {
  const num = String(n).padStart(6, "0");
  return prefix ? `${prefix}-${code}-${num}` : `${code}-${num}`;
}

export function categoryFor(settings: InventorySettings, key: string | null | undefined): InventoryCategory {
  return settings.categories.find((c) => c.key === key) ?? settings.categories[0] ?? DEFAULT_INVENTORY_CATEGORY;
}

/** The tier a market value falls in, or null when the business has no buy tiers. */
export function buyTierFor(tiers: BuyTier[], marketValueCents: number): BuyTier | null {
  const sorted = [...tiers].sort((a, b) => a.minCents - b.minCents);
  let hit: BuyTier | null = sorted[0] ?? null;
  for (const t of sorted) if (marketValueCents >= t.minCents) hit = t;
  return hit;
}

/** What the store offers to buy an item for, in cents. Null when the business has no buy tiers. */
export function buyPriceCents(tiers: BuyTier[], marketValueCents: number): number | null {
  const tier = buyTierFor(tiers, marketValueCents);
  return tier ? Math.round((marketValueCents * tier.ratePercent) / 100) : null;
}

/** The condition a new item on this platform starts with. */
export function defaultConditionFor(settings: InventorySettings, platform: string | null | undefined): string {
  const key = (platform ?? "").trim().toLowerCase();
  return (key && settings.platformConditions[key]) || settings.defaultCondition;
}

/** Free-form details kept on a product (platform, brand, model...). Only short strings survive. */
export const productDetailsSchema = z
  .object({
    /** Console maker for a game ("Nintendo"). */
    platformBrand: z.string().trim().max(60).optional(),
    /** Console a game runs on ("Game Boy", "PS5"). */
    platform: z.string().trim().max(60).optional(),
    /** Maker of the item itself (publisher for games). */
    brand: z.string().trim().max(60).optional(),
    model: z.string().trim().max(60).optional(),
    type: z.string().trim().max(60).optional(),
    year: z.string().trim().max(10).optional(),
  })
  .catch({});
export type ProductDetails = z.infer<typeof productDetailsSchema>;

export function parseDetails(raw: unknown): ProductDetails {
  const d = productDetailsSchema.parse(raw ?? {});
  return Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === "string" && v.trim())) as ProductDetails;
}

/** "Nintendo Game Boy" for a game, "Sony PS5" for a console, the brand otherwise. */
export function subtitleOf(details: ProductDetails): string {
  if (details.platform) return [details.platformBrand, details.platform].filter(Boolean).join(" ");
  return [details.brand, details.model].filter(Boolean).join(" ") || details.type || "";
}

/**
 * Key that groups copies of the same item kept as separate products (same title, kind, platform and
 * condition, usually at different prices). The scan station shows them as one card.
 */
export function stackKey(p: { name: string; category: string | null; condition: string | null; details: ProductDetails }): string {
  return [p.category ?? "", p.name.trim().toLowerCase(), (p.details.platform ?? "").trim().toLowerCase(), (p.condition ?? "").trim().toLowerCase()].join("|");
}

/**
 * The settings form edits lists as plain lines. Categories: "game | Game | G | 139973". Buy tiers: "20 | 50" (from
 * $20, 50%). Platform conditions: "Game Boy | Loose". Blank lines are skipped; the settings schema checks the rest.
 */
export function inventoryListsFromText(text: { categories: string; buyTiers: string; platformConditions: string }) {
  const rows = (s: string) =>
    s
      .split(/\r?\n/)
      .map((l) => l.split("|").map((c) => c.trim()))
      .filter((c) => c.some(Boolean));
  return {
    categories: rows(text.categories).map(([key = "", label = "", skuCode = "", ebayCategoryId = ""]) => ({ key: key.toLowerCase(), label: label || key, skuCode: skuCode.toUpperCase(), ebayCategoryId })),
    buyTiers: rows(text.buyTiers).map(([min = "", rate = ""]) => ({ minCents: Math.round(Number(min.replace(/[$,]/g, "")) * 100), ratePercent: Number(rate.replace("%", "")) })),
    platformConditions: Object.fromEntries(rows(text.platformConditions).map(([platform = "", condition = ""]) => [platform.toLowerCase(), condition])),
  };
}

export function inventoryListsToText(s: InventorySettings) {
  return {
    categories: s.categories.map((c) => [c.key, c.label, c.skuCode, c.ebayCategoryId].join(" | ")).join("\n"),
    buyTiers: [...s.buyTiers].sort((a, b) => a.minCents - b.minCents).map((t) => `${(t.minCents / 100).toString()} | ${t.ratePercent}`).join("\n"),
    platformConditions: Object.entries(s.platformConditions).map(([p, c]) => `${p} | ${c}`).join("\n"),
  };
}
