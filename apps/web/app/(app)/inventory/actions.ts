"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { toResult, type ActionResult } from "../../../lib/action-result";
import { getCtx, type Ctx } from "../../../lib/services/ctx";
import * as inventory from "../../../lib/services/inventory";
import * as ebay from "../../../lib/services/ebay";
import type { InventoryMatch } from "../../../lib/services/inventory";
import type { SyncResult } from "../../../lib/ebay/sync";

// Thin wrappers. The scan station needs data back, so these return { ok, data } instead of a message.

export type DataResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function data<T>(fn: (ctx: Ctx) => Promise<T>): Promise<DataResult<T>> {
  const ctx = await getCtx();
  try {
    return { ok: true, data: await fn(ctx) };
  } catch (e) {
    if ((e as { digest?: string })?.digest?.startsWith("NEXT_")) throw e;
    if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the form." };
    console.error(e);
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong." };
  }
}

export const lookupInventoryAction = async (code: string) => data((c) => inventory.lookupInventory(c, { code }));
export const priceForLabelAction = async (input: unknown) => data<InventoryMatch>((c) => inventory.priceForLabel(c, input));
export const receiveIntakeAction = async (input: unknown) => data<InventoryMatch[]>((c) => inventory.receiveIntake(c, input));
export const createItemAction = async (input: unknown) => data<InventoryMatch>((c) => inventory.createItem(c, input));
export const linkUpcAction = async (input: unknown) => data<InventoryMatch[]>((c) => inventory.linkUpc(c, input));

export async function saveEbaySettingsAction(input: unknown): Promise<ActionResult> {
  const ctx = await getCtx();
  return toResult(() => ebay.saveListingSettings(ctx, input));
}
export async function disconnectEbayAction(): Promise<ActionResult> {
  const ctx = await getCtx();
  return toResult(() => ebay.disconnectEbay(ctx));
}
export async function syncEbayNowAction(): Promise<DataResult<SyncResult>> {
  const r = await data((c) => ebay.syncEbayNow(c));
  revalidatePath("/inventory/ebay");
  return r;
}
