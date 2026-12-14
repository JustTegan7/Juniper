import "server-only";
import { after } from "next/server";
import { ebayConfigured } from "./client";

/**
 * Pushes stock and price changes to eBay right after the current response is sent, so a copy sold at the register
 * comes off eBay within seconds. Safe to call from any service: it does nothing when eBay is not set up, and the
 * sync itself skips businesses that have not connected eBay. Outside a request (tests, scripts) it does nothing;
 * the 5 minute sync picks the change up instead.
 */
export function requestEbaySync(workspaceId: string) {
  if (!ebayConfigured()) return;
  try {
    after(async () => {
      const { syncWorkspace } = await import("./sync");
      await syncWorkspace(workspaceId, { budgetMs: 45_000 });
    });
  } catch {
    // Not inside a request.
  }
}
