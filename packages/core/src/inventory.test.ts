import { describe, expect, it } from "vitest";
import { parseSettings } from "./business";
import { buyPriceCents, buyTierFor, categoryFor, defaultConditionFor, formatSku, looksLikeUpc, parseDetails, stackKey, subtitleOf } from "./inventory";

const tiers = [
  { minCents: 0, ratePercent: 10 },
  { minCents: 1000, ratePercent: 15 },
  { minCents: 2000, ratePercent: 50 },
  { minCents: 5000, ratePercent: 60 },
  { minCents: 20000, ratePercent: 70 },
];

describe("inventory rules", () => {
  it("tells UPCs from SKUs and titles", () => {
    expect(looksLikeUpc("045496590420")).toBe(true);
    expect(looksLikeUpc(" 12345678 ")).toBe(true);
    expect(looksLikeUpc("1234567")).toBe(false);
    expect(looksLikeUpc("RG-G-000037")).toBe(false);
    expect(looksLikeUpc("zelda")).toBe(false);
  });

  it("formats SKUs with and without a prefix", () => {
    expect(formatSku("RG", "G", 37)).toBe("RG-G-000037");
    expect(formatSku("", "I", 1234567)).toBe("I-1234567");
  });

  it("picks the buy tier from the market value", () => {
    expect(buyTierFor(tiers, 999)?.ratePercent).toBe(10);
    expect(buyTierFor(tiers, 1000)?.ratePercent).toBe(15);
    expect(buyTierFor(tiers, 25000)?.ratePercent).toBe(70);
    expect(buyPriceCents(tiers, 3000)).toBe(1500);
    expect(buyPriceCents(tiers, 1999)).toBe(300);
    expect(buyPriceCents([], 3000)).toBeNull();
  });

  it("defaults the condition from the platform", () => {
    const s = parseSettings({ inventory: { defaultCondition: "Cased", platformConditions: { "game boy": "Loose" } } }).inventory;
    expect(defaultConditionFor(s, "Game Boy ")).toBe("Loose");
    expect(defaultConditionFor(s, "PS5")).toBe("Cased");
    expect(defaultConditionFor(s, null)).toBe("Cased");
  });

  it("gives every business one category by default and falls back to the first", () => {
    const s = parseSettings({}).inventory;
    expect(s.categories).toHaveLength(1);
    expect(categoryFor(s, "nope").key).toBe("item");
    const bad = parseSettings({ inventory: { skuPrefix: "rg!" } });
    expect(bad.inventory.skuPrefix).toBe("");
  });

  it("keeps only useful details and builds subtitles and stack keys", () => {
    const d = parseDetails({ platformBrand: "Nintendo", platform: "Game Boy", brand: " ", junk: 4 });
    expect(d).toEqual({ platformBrand: "Nintendo", platform: "Game Boy" });
    expect(subtitleOf(d)).toBe("Nintendo Game Boy");
    expect(subtitleOf({ brand: "Sony", model: "PS5" })).toBe("Sony PS5");
    expect(parseDetails("nonsense")).toEqual({});
    expect(stackKey({ name: " Tetris", category: "game", condition: "Loose", details: d })).toBe(stackKey({ name: "tetris ", category: "game", condition: "loose", details: d }));
  });
});

describe("inventory settings text", () => {
  it("round trips the settings form lines", async () => {
    const { inventoryListsFromText, inventoryListsToText } = await import("./inventory");
    const lists = inventoryListsFromText({ categories: "Game | Game | g | 139973\n\nconsole|Console|C|139971", buyTiers: "0 | 10\n$20 | 50%", platformConditions: "Game Boy | Loose" });
    expect(lists.categories[0]).toEqual({ key: "game", label: "Game", skuCode: "G", ebayCategoryId: "139973" });
    expect(lists.buyTiers).toEqual([{ minCents: 0, ratePercent: 10 }, { minCents: 2000, ratePercent: 50 }]);
    expect(lists.platformConditions).toEqual({ "game boy": "Loose" });
    const s = parseSettings({ inventory: lists }).inventory;
    expect(inventoryListsFromText(inventoryListsToText(s))).toEqual(lists);
  });
});
