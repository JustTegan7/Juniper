import { describe, expect, it } from "vitest";
import { aspectsFor, centsOf, conditionFor, ebayImageUrl, listingDescription, listingTitle } from "./listing";

const game = { name: "Tetris", condition: "cib", upc: null, details: { platformBrand: "Nintendo", platform: "Game Boy", brand: "Nintendo" } };
const cable = { name: "HDMI Cable", condition: null, upc: null, details: { brand: "Sony", type: "Cable" } };

describe("eBay listing content", () => {
  it("builds titles with platform and condition, capped at 80", () => {
    expect(listingTitle(game)).toBe("Tetris - Nintendo Game Boy - CIB");
    expect(listingTitle({ ...game, name: "Nintendo Game Boy Camera" })).toBe("Nintendo Game Boy Camera - CIB");
    expect(listingTitle({ ...cable, name: "x".repeat(100) })).toHaveLength(80);
  });

  it("escapes the description and adds the footer", () => {
    expect(listingDescription({ ...game, name: "A <b>" }, "Sold by Shop & Co.")).toBe("<p>A &lt;b&gt; for Nintendo Game Boy.</p><p>Condition: Cib.</p><p>Sold by Shop &amp; Co.</p>");
  });

  it("maps conditions and aspects", () => {
    expect(conditionFor({ ...game, condition: "Sealed" })).toEqual({ condition: "NEW" });
    expect(conditionFor(game).condition).toBe("USED_VERY_GOOD");
    expect(conditionFor(cable).condition).toBe("USED_EXCELLENT");
    expect(conditionFor({ ...cable, condition: "for parts" }).condition).toBe("FOR_PARTS_OR_NOT_WORKING");
    expect(aspectsFor(game)).toEqual({ Platform: ["Nintendo Game Boy"], "Game Name": ["Tetris"], Publisher: ["Nintendo"] });
    expect(aspectsFor(cable)).toEqual({ Brand: ["Sony"], Type: ["Cable"] });
  });

  it("only accepts https photos and trims Wix transforms", () => {
    expect(ebayImageUrl("https://static.wixstatic.com/media/abc_123.jpg/v1/fill/w_300/abc.avif")).toBe("https://static.wixstatic.com/media/abc_123.jpg");
    expect(ebayImageUrl("http://x.test/a.jpg")).toBeNull();
    expect(ebayImageUrl("/local.jpg")).toBeNull();
    expect(ebayImageUrl(undefined)).toBeNull();
  });

  it("reads eBay money", () => {
    expect(centsOf({ value: "12.345" })).toBe(1235);
    expect(centsOf(undefined)).toBe(0);
    expect(centsOf({ value: "abc" })).toBe(0);
  });
});
