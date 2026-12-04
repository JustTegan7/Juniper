import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCtx, requireManager } from "../../../../lib/services/ctx";
import { consentUrl, ebayConfigured } from "../../../../lib/ebay/client";

export const dynamic = "force-dynamic";

/** Starts eBay's consent flow for the active business. Managers only. */
export async function GET() {
  const ctx = await getCtx();
  requireManager(ctx);
  if (!ebayConfigured()) redirect("/inventory/ebay?error=" + encodeURIComponent("eBay keys are not set up on this server."));
  const state = randomBytes(24).toString("base64url");
  // The business is remembered with the state, so the callback connects the business that started the flow.
  (await cookies()).set("ebay_oauth_state", `${state}.${ctx.workspace.id}`, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 10 * 60, path: "/" });
  redirect(consentUrl(state));
}
