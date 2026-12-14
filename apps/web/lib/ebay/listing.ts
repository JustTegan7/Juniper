import type { ProductDetails } from "@evergreen/core";

/** What an eBay listing says about a product. Pure, so it is tested without eBay. */

export type ListingSource = { name: string; condition: string | null; upc: string | null; details: ProductDetails };

/**
 * eBay needs a public https photo it can fetch. Photos from the old Wix site carry resize and AVIF steps in the
 * link, which eBay may refuse, so those are trimmed back to the original upload.
 */
export function ebayImageUrl(image: string | undefined | null): string | null {
  const url = (image ?? "").trim();
  const wix = url.match(/^(https:\/\/static\.wixstatic\.com\/media\/[^/]+)\/v1\//);
  if (wix) return wix[1]!;
  return url.startsWith("https://") ? url : null;
}

/** Games list their platform; everything else lists brand and model. */
export function platformOf(d: ProductDetails): string {
  if (d.platform) return [d.platformBrand, d.platform].filter(Boolean).join(" ");
  return [d.brand, d.model].filter(Boolean).join(" ");
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

/** "Tetris - Nintendo Game Boy - Loose", at most 80 characters. */
export function listingTitle(p: ListingSource): string {
  const parts = [p.name];
  const platform = platformOf(p.details);
  if (platform && !p.name.toLowerCase().includes(platform.toLowerCase())) parts.push(platform);
  if (p.condition) parts.push(p.condition.toUpperCase() === "CIB" ? "CIB" : capitalize(p.condition));
  return parts.join(" - ").slice(0, 80);
}

export function listingDescription(p: ListingSource, footer: string): string {
  const platform = platformOf(p.details);
  return [
    `<p>${escapeHtml(p.name)}${platform ? ` for ${escapeHtml(platform)}` : ""}.</p>`,
    p.condition ? `<p>Condition: ${escapeHtml(capitalize(p.condition))}.</p>` : "",
    footer ? `<p>${escapeHtml(footer)}</p>` : "",
  ].join("");
}

export function aspectsFor(p: ListingSource): Record<string, string[]> {
  const d = p.details;
  const aspects: Record<string, string | undefined> = d.platform
    ? { Platform: platformOf(d), "Game Name": p.name, Publisher: d.brand }
    : { Brand: d.brand, Model: d.model, Type: d.type };
  return Object.fromEntries(
    Object.entries(aspects)
      .filter(([, v]) => v?.trim())
      .map(([k, v]) => [k, [v!.trim()]]),
  );
}

/** Maps the store's condition words (Loose, CIB, Sealed...) to eBay's condition values. */
export function conditionFor(p: ListingSource): { condition: string; conditionDescription?: string } {
  const raw = p.condition ?? "";
  const c = raw.toLowerCase();
  if (c.includes("sealed") || c === "new") return { condition: "NEW" };
  if (c.includes("parts") || c.includes("broken")) return { condition: "FOR_PARTS_OR_NOT_WORKING", conditionDescription: capitalize(raw) };
  const conditionDescription =
    c === "loose"
      ? "Loose: game only, no case or manual. Tested and working."
      : c === "cib"
        ? "Complete in box: game, case and manual. Tested and working."
        : raw
          ? `${capitalize(raw)}. Tested and working.`
          : "Tested and working.";
  return { condition: p.details.platform ? "USED_VERY_GOOD" : "USED_EXCELLENT", conditionDescription };
}

/** "12.50" for 1250 cents. */
export const ebayMoney = (cents: number) => ({ value: (cents / 100).toFixed(2), currency: "USD" });

/** "12.50" to 1250. Missing or unreadable is 0. */
export function centsOf(v: { value?: string } | undefined | null): number {
  const n = Number(v?.value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
