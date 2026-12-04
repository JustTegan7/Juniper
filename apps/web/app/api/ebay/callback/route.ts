import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auditLog } from "@evergreen/db";
import { getCtx, requireManager } from "../../../../lib/services/ctx";
import { connectWithCode } from "../../../../lib/ebay/client";
import { requestEbaySync } from "../../../../lib/ebay/trigger";
import { auditRow } from "../../../../lib/audit";
import { db } from "../../../../lib/db";
import { actorOf } from "../../../../lib/services/ctx";

export const dynamic = "force-dynamic";

const back = (error: string) => "/inventory/ebay?error=" + encodeURIComponent(error);

/** eBay sends the seller here (the RuName's "auth accepted" URL) after they grant access. */
export async function GET(request: NextRequest) {
  const ctx = await getCtx();
  requireManager(ctx);
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const saved = jar.get("ebay_oauth_state")?.value ?? "";
  jar.delete("ebay_oauth_state");
  const [state, workspaceId] = saved.split(".");

  const code = params.get("code");
  if (!code || !state || params.get("state") !== state) redirect(back("eBay sign in was cancelled or expired. Try again."));
  if (workspaceId !== ctx.workspace.id) redirect(back("You switched business while signing in to eBay. Switch back and try again."));

  try {
    await connectWithCode(ctx.workspace.id, code);
    await db().insert(auditLog).values(auditRow(actorOf(ctx), "ebay", ctx.workspace.id, "connected"));
  } catch (err) {
    redirect(back(err instanceof Error ? err.message : "Could not connect to eBay."));
  }
  requestEbaySync(ctx.workspace.id);
  redirect("/inventory/ebay?connected=1");
}
