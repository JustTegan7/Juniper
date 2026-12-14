import "server-only";
import { EbayApiError, MARKETPLACE_ID, ebayEnvironmentLabel, ebayFetch } from "./client";

export type Policy = { id: string; name: string };
export type BusinessPolicies = { fulfillment: Policy[]; payment: Policy[]; return: Policy[] };

/**
 * The seller's shipping, payment and return policies, for picking listing defaults. Opts the account into
 * business policies if it is not yet, and in sandbox (which has no Seller Hub) creates a default of each kind.
 */
export async function listBusinessPolicies(workspaceId: string, businessName: string): Promise<BusinessPolicies> {
  let policies: BusinessPolicies;
  try {
    policies = await fetchBusinessPolicies(workspaceId);
  } catch (err) {
    if (!notOptedIn(err)) throw err;
    await ebayFetch(workspaceId, "/sell/account/v1/program/opt_in", { method: "POST", body: { programType: "SELLING_POLICY_MANAGEMENT" } });
    try {
      policies = await fetchBusinessPolicies(workspaceId);
    } catch (retryErr) {
      if (!notOptedIn(retryErr)) throw retryErr;
      throw new Error("Business policies were just turned on for this eBay account. eBay can take a few minutes to apply that, so reload this page shortly.");
    }
  }
  if (ebayEnvironmentLabel() === "sandbox") {
    const missing = (["fulfillment", "payment", "return"] as const).filter((k) => policies[k].length === 0);
    if (missing.length) {
      await Promise.all(missing.map((k) => createSandboxPolicy(workspaceId, businessName, k)));
      policies = await fetchBusinessPolicies(workspaceId);
    }
  }
  return policies;
}

function notOptedIn(err: unknown) {
  return err instanceof EbayApiError && err.errors.some((e) => e.errorId === 20403 || /not eligible for business policy/i.test(e.message));
}

const ALL_CATEGORIES = [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES" }];

/** A simple default policy so a fresh sandbox test seller can list items. */
async function createSandboxPolicy(workspaceId: string, businessName: string, kind: keyof BusinessPolicies) {
  const base = { marketplaceId: MARKETPLACE_ID, categoryTypes: ALL_CATEGORIES };
  const name = businessName.slice(0, 40);
  if (kind === "fulfillment") {
    await ebayFetch(workspaceId, "/sell/account/v1/fulfillment_policy", {
      method: "POST",
      body: {
        ...base,
        name: `${name} Free Shipping`,
        handlingTime: { value: 1, unit: "DAY" },
        shippingOptions: [
          { optionType: "DOMESTIC", costType: "FLAT_RATE", shippingServices: [{ sortOrder: 1, shippingCarrierCode: "USPS", shippingServiceCode: "USPSPriority", shippingCost: { value: "0.00", currency: "USD" }, freeShipping: true }] },
        ],
      },
    });
  } else if (kind === "payment") {
    await ebayFetch(workspaceId, "/sell/account/v1/payment_policy", { method: "POST", body: { ...base, name: `${name} Payment`, immediatePay: true } });
  } else {
    await ebayFetch(workspaceId, "/sell/account/v1/return_policy", {
      method: "POST",
      body: { ...base, name: `${name} 30 Day Returns`, returnsAccepted: true, returnPeriod: { value: 30, unit: "DAY" }, refundMethod: "MONEY_BACK", returnShippingCostPayer: "BUYER" },
    });
  }
}

async function fetchBusinessPolicies(workspaceId: string): Promise<BusinessPolicies> {
  const q = `?marketplace_id=${MARKETPLACE_ID}`;
  const [fulfillment, payment, returns] = await Promise.all([
    ebayFetch<{ fulfillmentPolicies?: { fulfillmentPolicyId: string; name: string }[] }>(workspaceId, `/sell/account/v1/fulfillment_policy${q}`),
    ebayFetch<{ paymentPolicies?: { paymentPolicyId: string; name: string }[] }>(workspaceId, `/sell/account/v1/payment_policy${q}`),
    ebayFetch<{ returnPolicies?: { returnPolicyId: string; name: string }[] }>(workspaceId, `/sell/account/v1/return_policy${q}`),
  ]);
  return {
    fulfillment: (fulfillment.fulfillmentPolicies ?? []).map((p) => ({ id: p.fulfillmentPolicyId, name: p.name })),
    payment: (payment.paymentPolicies ?? []).map((p) => ({ id: p.paymentPolicyId, name: p.name })),
    return: (returns.returnPolicies ?? []).map((p) => ({ id: p.returnPolicyId, name: p.name })),
  };
}

/** eBay location keys allow 36 letters, numbers, dashes and underscores. */
export function locationKeyFor(slug: string): string {
  return `juniper-${slug}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 36);
}

/** Creates the warehouse location every offer ships from. Only a ZIP and country are needed. Fine if it already exists. */
export async function ensureStoreLocation(workspaceId: string, key: string, businessName: string, postalCode: string) {
  try {
    await ebayFetch(workspaceId, `/sell/inventory/v1/location/${encodeURIComponent(key)}`, {
      method: "POST",
      body: { name: businessName.slice(0, 1000), locationTypes: ["WAREHOUSE"], location: { address: { postalCode, country: "US" } } },
    });
  } catch (err) {
    const exists = err instanceof EbayApiError && (err.status === 409 || err.errors.some((e) => e.errorId === 25803));
    if (!exists) throw err;
  }
  return key;
}
