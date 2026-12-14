import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isManager } from "@evergreen/core";
import { getCtx, requireModule } from "../../../../lib/services/ctx";
import { ebayStatus } from "../../../../lib/services/ebay";
import { InventoryTabs } from "../InventoryTabs";
import { EbayPanel } from "./EbayPanel";

export const metadata: Metadata = { title: "eBay" };

export default async function EbayPage({ searchParams }: { searchParams: Promise<{ error?: string; connected?: string }> }) {
  const ctx = await getCtx();
  requireModule(ctx, "shop");
  if (!isManager(ctx.role)) redirect("/register");
  const { error, connected } = await searchParams;
  const status = await ebayStatus(ctx);
  const unlisted = ctx.workspace.settings.inventory.categories.filter((c) => !c.ebayCategoryId).map((c) => c.label);
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold">Inventory</h1>
      <InventoryTabs current="ebay" />
      <EbayPanel {...status} unlistedCategories={unlisted} flash={error ? { kind: "error", message: error } : connected ? { kind: "ok", message: "eBay connected." } : null} />
    </div>
  );
}
