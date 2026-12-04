import { NextResponse, type NextRequest } from "next/server";
import { syncAllConnected } from "../../../../lib/ebay/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Imports eBay sales and pushes stock for every business with eBay connected. Called every 5 minutes by the
 * GitHub Actions workflow (.github/workflows/ebay-sync.yml) and once a day by Vercel Cron, both with CRON_SECRET.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("Not allowed", { status: 401 });
  return NextResponse.json(await syncAllConnected(240_000));
}
