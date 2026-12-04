import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { isManager } from "@evergreen/core";
import { workspaces } from "@evergreen/db";
import { db } from "../../../../lib/db";
import { getCtx, requireModule } from "../../../../lib/services/ctx";
import { listPlatforms } from "../../../../lib/services/inventory";
import { InventoryTabs } from "../InventoryTabs";
import { ScanStation } from "./ScanStation";

export const metadata: Metadata = { title: "Scan station" };

export default async function ScanPage() {
  const ctx = await getCtx();
  requireModule(ctx, "shop");
  if (!isManager(ctx.role)) redirect("/register");
  const [platforms, [ws]] = await Promise.all([listPlatforms(ctx), db().select({ logoUrl: workspaces.logoUrl }).from(workspaces).where(and(eq(workspaces.id, ctx.workspace.id)))]);
  const inv = ctx.workspace.settings.inventory;
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold">Inventory</h1>
      <InventoryTabs current="scan" />
      <ScanStation
        workspaceId={ctx.workspace.id}
        platforms={platforms}
        settings={{ categories: inv.categories.map((c) => ({ key: c.key, label: c.label })), conditions: inv.conditions, defaultCondition: inv.defaultCondition, platformConditions: inv.platformConditions, buyTiers: inv.buyTiers }}
        label={{ businessName: ctx.workspace.name, logoUrl: ws?.logoUrl ?? null }}
      />
    </div>
  );
}
