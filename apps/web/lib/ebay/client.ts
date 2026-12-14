import "server-only";
import { eq } from "drizzle-orm";
import { ebayConnections } from "@evergreen/db";
import { db } from "../db";
import { decryptSecret, encryptSecret } from "../helcim/crypto";

/**
 * eBay REST client. One Evergreen developer keyset (deploy settings) serves every business; each business connects
 * its own seller account once through eBay's consent page, and its refresh token (valid about 18 months) is stored
 * encrypted in ebay_connections and traded for 2 hour access tokens as needed.
 *
 * Env: EBAY_ENVIRONMENT ("sandbox" or "production", default sandbox), EBAY_CLIENT_ID (App ID), EBAY_CLIENT_SECRET
 * (Cert ID), EBAY_RUNAME (the RuName whose "auth accepted" URL is https://<juniper-host>/api/ebay/callback).
 * Tokens are encrypted with EBAY_ENCRYPTION_KEY, or HELCIM_ENCRYPTION_KEY when that is not set.
 */

export const MARKETPLACE_ID = "EBAY_US";

const SCOPES = [
  "https://api.ebay.com/oauth/api_scope",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
  "https://api.ebay.com/oauth/api_scope/sell.fulfillment",
];

const isProduction = () => process.env.EBAY_ENVIRONMENT?.trim() === "production";
const apiBase = () => (isProduction() ? "https://api.ebay.com" : "https://api.sandbox.ebay.com");
const authBase = () => (isProduction() ? "https://auth.ebay.com" : "https://auth.sandbox.ebay.com");
const tokenKey = () => process.env.EBAY_ENCRYPTION_KEY || process.env.HELCIM_ENCRYPTION_KEY;

function credentials() {
  // Trimmed: values pasted into a dashboard often carry a trailing newline, which eBay rejects.
  const clientId = process.env.EBAY_CLIENT_ID?.trim();
  const clientSecret = process.env.EBAY_CLIENT_SECRET?.trim();
  const ruName = process.env.EBAY_RUNAME?.trim();
  if (!clientId || !clientSecret || !ruName) throw new Error("Set EBAY_CLIENT_ID, EBAY_CLIENT_SECRET and EBAY_RUNAME to use eBay.");
  return { clientId, clientSecret, ruName };
}

export function ebayConfigured(): boolean {
  return Boolean(process.env.EBAY_CLIENT_ID?.trim() && process.env.EBAY_CLIENT_SECRET?.trim() && process.env.EBAY_RUNAME?.trim() && tokenKey());
}

export function ebayEnvironmentLabel(): "production" | "sandbox" {
  return isProduction() ? "production" : "sandbox";
}

/** eBay's consent page. eBay sends the seller back to the RuName's accept URL with a code. */
export function consentUrl(state: string): string {
  const { clientId, ruName } = credentials();
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: ruName, response_type: "code", scope: SCOPES.join(" "), state });
  return `${authBase()}/oauth2/authorize?${params}`;
}

type TokenResponse = { access_token: string; expires_in: number; refresh_token?: string; refresh_token_expires_in?: number };

async function requestToken(body: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret } = credentials();
  const res = await fetch(`${apiBase()}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` },
    body: new URLSearchParams(body),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse & { error?: string; error_description?: string };
  if (!res.ok) throw new Error(`eBay sign in failed: ${json.error_description ?? json.error ?? res.status}`);
  return json;
}

/** Renew a minute early so a token never expires mid request. */
const expiresAt = (seconds: number) => new Date(Date.now() + (seconds - 60) * 1000);

/** Finishes the consent flow for one business: trades the one time code for tokens and stores them. */
export async function connectWithCode(workspaceId: string, code: string) {
  const { ruName } = credentials();
  const token = await requestToken({ grant_type: "authorization_code", code, redirect_uri: ruName });
  const key = tokenKey();
  const values = {
    accessTokenEnc: encryptSecret(token.access_token, key),
    accessTokenExpiresAt: expiresAt(token.expires_in),
    refreshTokenEnc: token.refresh_token ? encryptSecret(token.refresh_token, key) : null,
    refreshTokenExpiresAt: token.refresh_token_expires_in ? expiresAt(token.refresh_token_expires_in) : null,
    lastSyncError: null,
    deletedAt: null,
  };
  await db()
    .insert(ebayConnections)
    // Only orders placed from now on are imported; older sales are already reflected in the stock counts.
    .values({ workspaceId, ...values, ordersSyncedThrough: new Date() })
    .onConflictDoUpdate({ target: ebayConnections.workspaceId, set: values });
}

async function accessToken(workspaceId: string): Promise<string> {
  const d = db();
  const [c] = await d.select().from(ebayConnections).where(eq(ebayConnections.workspaceId, workspaceId));
  if (!c?.refreshTokenEnc) throw new Error("eBay is not connected.");
  const key = tokenKey();
  if (c.accessTokenEnc && c.accessTokenExpiresAt && c.accessTokenExpiresAt > new Date()) return decryptSecret(c.accessTokenEnc, key);
  const token = await requestToken({ grant_type: "refresh_token", refresh_token: decryptSecret(c.refreshTokenEnc, key), scope: SCOPES.join(" ") });
  await d
    .update(ebayConnections)
    .set({ accessTokenEnc: encryptSecret(token.access_token, key), accessTokenExpiresAt: expiresAt(token.expires_in) })
    .where(eq(ebayConnections.workspaceId, workspaceId));
  return token.access_token;
}

export type EbayErrorDetail = { errorId: number; message: string; longMessage?: string; parameters?: { name: string; value: string }[] };

export class EbayApiError extends Error {
  constructor(
    readonly status: number,
    readonly errors: EbayErrorDetail[],
  ) {
    super(errors.map(describeError).join("; ") || `eBay request failed (${status})`);
  }
}

/** eBay's text is often generic. The error id and parameters say which field it rejected. */
function describeError(e: EbayErrorDetail) {
  const params = (e.parameters ?? [])
    .filter((p) => p.value)
    .map((p) => `${p.name}=${p.value}`)
    .join(", ");
  return `${e.longMessage || e.message} (eBay error ${e.errorId}${params ? `: ${params}` : ""})`;
}

/** Calls an eBay REST endpoint (path relative to the API host) as the business's connected seller. */
export async function ebayFetch<T = unknown>(workspaceId: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${await accessToken(workspaceId)}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      // fetch sends "Accept-Language: *" by default, which eBay rejects.
      "Accept-Language": "en-US",
      "Content-Language": "en-US",
      "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE_ID,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const text = await res.text();
  let json: { errors?: EbayErrorDetail[] } | undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    if (res.ok) throw new Error(`eBay sent an unreadable answer for ${path}`);
  }
  if (!res.ok) throw new EbayApiError(res.status, json?.errors ?? []);
  return json as T;
}
