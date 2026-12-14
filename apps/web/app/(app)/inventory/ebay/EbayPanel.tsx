"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { disconnectEbayAction, saveEbaySettingsAction, syncEbayNowAction } from "../actions";
import { useAct } from "../../../../components/app/useAct";

type Policy = { id: string; name: string };
type Props = {
  configured: boolean;
  environment: "production" | "sandbox";
  connected: boolean;
  flash: { kind: "ok" | "error"; message: string } | null;
  policies: { fulfillment: Policy[]; payment: Policy[]; return: Policy[] } | null;
  policyError: string | null;
  selected: { fulfillmentPolicyId: string; paymentPolicyId: string; returnPolicyId: string; hasLocation: boolean };
  lastSyncAt: string | null;
  lastSyncError: string | null;
  liveCount: number;
  problems: { sku: string; name: string; error: string }[];
  recentSales: { id: string; orderNumber: number; totalCents: number; createdAt: string; items: string }[];
  unlistedCategories: string[];
};

const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

export function EbayPanel(props: Props) {
  const { configured, environment, connected, flash } = props;
  return (
    <div className="max-w-2xl space-y-4">
      <div className="card space-y-1 p-4">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold">eBay sync</h2>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${environment === "production" ? "bg-sage/20" : "bg-pending/20"}`}>{environment}</span>
        </div>
        <p className="text-sm text-muted">
          Everything in stock is listed on eBay at its price. Sales at the register take stock off eBay right away, and eBay sales come in as orders and take stock off here every few minutes.
        </p>
      </div>

      {flash && (
        <p role={flash.kind === "error" ? "alert" : "status"} className={`card p-3 text-sm ${flash.kind === "error" ? "border-red-400" : ""}`}>
          {flash.message}
        </p>
      )}

      {!configured ? (
        <div className="card p-4 text-sm">
          <p className="font-semibold">eBay keys are not set up</p>
          <p className="text-muted">Evergreen needs to add EBAY_CLIENT_ID, EBAY_CLIENT_SECRET and EBAY_RUNAME to this server first.</p>
        </div>
      ) : !connected ? (
        <div className="card space-y-3 p-4">
          <p>Sign in to the eBay seller account this business lists from.</p>
          <a className="btn btn-primary" href="/api/ebay/connect">Connect eBay</a>
        </div>
      ) : (
        <>
          <ListingSettings {...props} />
          <SyncStatus {...props} />
        </>
      )}

      {props.unlistedCategories.length > 0 && connected && (
        <p className="text-xs text-muted">Not listed on eBay because they have no eBay category: {props.unlistedCategories.join(", ")}. Set one in Settings, Inventory.</p>
      )}

      {props.recentSales.length > 0 && (
        <div className="card p-4">
          <h2 className="mb-2 font-semibold">Recent eBay sales</h2>
          <ul className="divide-y divide-line">
            {props.recentSales.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate">{s.items || "No items"}</span>
                  <span className="text-xs text-muted">Order {s.orderNumber} · {when(s.createdAt)}</span>
                </span>
                <span className="font-semibold">{money(s.totalCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PolicySelect({ name, label, options, value }: { name: string; label: string; options: Policy[]; value: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select name={name} className="input" defaultValue={value} required>
        <option value="">Pick one</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    </label>
  );
}

function ListingSettings({ policies, policyError, selected }: Props) {
  const router = useRouter();
  const { act, pending } = useAct();
  if (policyError || !policies) {
    return (
      <div role="alert" className="card border-red-400 p-4 text-sm">
        <p className="font-semibold">Could not load your eBay business policies</p>
        <p>{policyError}</p>
        <p className="text-muted">Make sure business policies are on for the account (eBay Seller Hub, Account, Business policies) and that it has at least one shipping, payment and return policy.</p>
      </div>
    );
  }
  return (
    <form
      className="card space-y-3 p-4"
      action={(f) =>
        act(
          () => saveEbaySettingsAction({ fulfillmentPolicyId: f.get("fulfillment"), paymentPolicyId: f.get("payment"), returnPolicyId: f.get("returns"), postalCode: f.get("postalCode") ?? undefined }),
          () => router.refresh(),
        )
      }
    >
      <h2 className="font-semibold">Listing settings</h2>
      <PolicySelect name="fulfillment" label="Shipping policy" options={policies.fulfillment} value={selected.fulfillmentPolicyId} />
      <PolicySelect name="payment" label="Payment policy" options={policies.payment} value={selected.paymentPolicyId} />
      <PolicySelect name="returns" label="Return policy" options={policies.return} value={selected.returnPolicyId} />
      {!selected.hasLocation && (
        <label className="block max-w-48">
          <span className="label">Ship from ZIP code</span>
          <input name="postalCode" className="input" inputMode="numeric" required />
        </label>
      )}
      <button className="btn btn-primary" disabled={pending}>Save</button>
    </form>
  );
}

function SyncStatus({ lastSyncAt, lastSyncError, liveCount, problems }: Props) {
  const router = useRouter();
  const [syncing, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const { act, pending } = useAct();
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <div className="card space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Sync</h2>
          <p className="text-sm text-muted">{plural(liveCount, "live listing")} · last synced {lastSyncAt ? when(lastSyncAt) : "never"}</p>
        </div>
        <button
          className="btn btn-soft"
          disabled={syncing}
          onClick={() =>
            start(async () => {
              const r = await syncEbayNowAction();
              if (!r.ok) return setResult(r.error);
              const s = r.data;
              setResult(
                s.status === "ok"
                  ? `Imported ${plural(s.ordersImported, "eBay order")}, updated ${plural(s.listingsPushed, "listing")}${s.listingErrors ? `, ${s.listingErrors} failed` : ""}.${s.listingsRemaining ? ` ${s.listingsRemaining} more to go; sync again to carry on.` : ""}`
                  : s.status === "skipped"
                    ? s.reason
                    : s.error,
              );
              router.refresh();
            })
          }
        >
          {syncing ? "Syncing..." : "Sync now"}
        </button>
      </div>
      {result && <p role="status" className="text-sm">{result}</p>}
      {lastSyncError && <p className="rounded-md bg-surface-2 p-2 text-sm">{lastSyncError}</p>}
      {problems.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">{plural(problems.length, "item")} could not be listed</p>
          <ul className="space-y-2">
            {problems.map((p) => (
              <li key={p.sku} className="text-sm">
                {p.name} <span className="text-xs text-muted">{p.sku}</span>
                <span className="block text-xs text-overdue">{p.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex justify-end">
        <button
          className="btn btn-ghost btn-sm text-muted"
          disabled={pending}
          onClick={() => {
            if (confirm("Disconnect eBay? Listings stay up on eBay but stop syncing.")) act(() => disconnectEbayAction(), () => router.refresh());
          }}
        >
          Disconnect eBay
        </button>
      </div>
    </div>
  );
}
