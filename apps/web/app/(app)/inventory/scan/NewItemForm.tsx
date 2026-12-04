"use client";

import { useState, useTransition } from "react";
import { defaultConditionFor, parsePrice } from "@evergreen/core";
import { createItemAction } from "../actions";
import { BuyHint } from "./BuyHint";
import type { InventoryMatch, Platform, StationSettings } from "./types";

/** Adds an item that is not in stock yet. A new SKU is minted for its label. */
export function NewItemForm({
  initialTitle,
  initialUpc,
  platforms,
  settings,
  onCreated,
  onCancel,
}: {
  initialTitle: string;
  initialUpc: string;
  platforms: Platform[];
  settings: StationSettings;
  onCreated: (m: InventoryMatch, opts: { print: boolean }) => void;
  onCancel: () => void;
}) {
  const [category, setCategory] = useState(settings.categories[0]?.key ?? "");
  const [platformBrand, setPlatformBrand] = useState("");
  const [platform, setPlatform] = useState("");
  const [condition, setCondition] = useState(settings.defaultCondition);
  const [conditionPicked, setConditionPicked] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const valueCents = parsePrice(value) || null;
  const brands = [...new Set(platforms.map((p) => p.brand).filter(Boolean))];
  const models = [...new Set(platforms.filter((p) => !platformBrand || p.brand.toLowerCase() === platformBrand.trim().toLowerCase()).map((p) => p.model))];
  const fullSettings = { ...settings, skuPrefix: "", categories: [], listingFooter: "" };

  function submit(form: HTMLFormElement, print: boolean) {
    if (!form.reportValidity()) return;
    const f = new FormData(form);
    setError(null);
    start(async () => {
      const r = await createItemAction({
        name: f.get("name"),
        category,
        platformBrand: platformBrand || undefined,
        platform: platform || undefined,
        brand: f.get("brand") || undefined,
        marketValueCents: valueCents ?? 0,
        quantity: f.get("quantity"),
        condition: condition || undefined,
        upc: f.get("upc") || undefined,
      });
      if (!r.ok) return setError(r.error);
      onCreated(r.data, { print });
    });
  }

  return (
    <form
      className="card space-y-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit(e.currentTarget, true);
      }}
    >
      <div>
        <h2 className="font-semibold">Add new item</h2>
        <p className="text-sm text-muted">A new barcode is made for it. Put it on the label sheet now or print it later.</p>
      </div>
      <label className="block">
        <span className="label">Title</span>
        <input name="name" className="input" defaultValue={initialTitle} required autoFocus autoComplete="off" />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        {settings.categories.length > 1 && (
          <label className="block">
            <span className="label">Kind</span>
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
              {settings.categories.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
        )}
        <label className="block">
          <span className="label">Platform brand</span>
          <input className="input" list="platform-brands" value={platformBrand} onChange={(e) => setPlatformBrand(e.target.value)} placeholder="Nintendo" autoComplete="off" />
          <datalist id="platform-brands">{brands.map((b) => <option key={b} value={b} />)}</datalist>
        </label>
        <label className="block">
          <span className="label">Platform</span>
          <input
            className="input"
            list="platform-models"
            value={platform}
            placeholder="Switch"
            autoComplete="off"
            onChange={(e) => {
              setPlatform(e.target.value);
              if (!conditionPicked) setCondition(defaultConditionFor(fullSettings, e.target.value));
            }}
          />
          <datalist id="platform-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="label">Price guide value</span>
          <input className="input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="$0.00" required />
        </label>
        <label className="block">
          <span className="label">Quantity</span>
          <input name="quantity" type="number" min={1} max={999} className="input" defaultValue={1} required />
        </label>
        <label className="block">
          <span className="label">Condition</span>
          {settings.conditions.length ? (
            <select className="input" value={condition} onChange={(e) => { setCondition(e.target.value); setConditionPicked(true); }}>
              <option value="">None</option>
              {settings.conditions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : (
            <input className="input" value={condition} onChange={(e) => { setCondition(e.target.value); setConditionPicked(true); }} />
          )}
        </label>
      </div>
      <BuyHint tiers={settings.buyTiers} marketValueCents={valueCents} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="label">Publisher or brand (optional)</span>
          <input name="brand" className="input" autoComplete="off" />
        </label>
        <label className="block">
          <span className="label">Retail UPC (optional, scan the box)</span>
          <input name="upc" className="input" defaultValue={initialUpc} inputMode="numeric" autoComplete="off" />
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-overdue">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="button" className="btn btn-soft" disabled={saving} onClick={(e) => submit(e.currentTarget.form!, false)}>Add without printing</button>
        <button className="btn btn-primary" disabled={saving}>{saving ? "Adding..." : "Add and make barcode"}</button>
      </div>
    </form>
  );
}
