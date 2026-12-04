"use client";

import { buyPriceCents, buyTierFor, type BuyTier } from "@evergreen/core";
import { money } from "./types";

/** The trade in offer the business's buy tiers give for a price guide value. */
export function BuyHint({ tiers, marketValueCents }: { tiers: BuyTier[]; marketValueCents: number | null }) {
  if (!tiers.length) return null;
  if (!marketValueCents) return <p className="text-sm text-muted">Enter the price guide value to see the buy price.</p>;
  const tier = buyTierFor(tiers, marketValueCents)!;
  return (
    <p className="text-sm">
      Buy for <b>{money(buyPriceCents(tiers, marketValueCents)!)}</b> <span className="text-muted">({tier.ratePercent}% of {money(marketValueCents)})</span>
    </p>
  );
}
