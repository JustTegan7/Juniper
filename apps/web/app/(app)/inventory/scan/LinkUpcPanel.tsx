"use client";

import { useState, useTransition } from "react";
import { linkUpcAction, lookupInventoryAction } from "../actions";
import type { InventoryMatch } from "./types";

/** Conditions share a title, so each title is listed once. */
function uniqueTitles(matches: InventoryMatch[]) {
  const seen = new Set<string>();
  return matches.filter((m) => {
    const key = `${m.category}|${m.name}|${m.subtitle}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Shown when a scanned box barcode is not on anything yet: find its title and save the UPC on it. */
export function LinkUpcPanel({ upc, onLinked, onAddNew }: { upc: string; onLinked: (m: InventoryMatch[]) => void; onAddNew: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<InventoryMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [, startLink] = useTransition();

  return (
    <div className="card space-y-3 p-4">
      <div>
        <h2 className="font-semibold">Link UPC {upc} to a title</h2>
        <p className="text-sm text-muted">Search for the item this box belongs to. The UPC is saved on every condition of that title, so the next scan of this box finds it straight away.</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!query.trim()) return;
          setError(null);
          startSearch(async () => {
            const r = await lookupInventoryAction(query);
            if (r.ok) setResults(uniqueTitles(r.data));
            else setError(r.error);
          });
        }}
      >
        <input className="input flex-1" autoFocus placeholder="Type the title" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
        <button className="btn btn-soft" disabled={searching}>{searching ? "Searching..." : "Search"}</button>
      </form>
      {error && <p role="alert" className="text-sm text-overdue">{error}</p>}
      {results?.length === 0 && <p className="text-sm text-muted">No titles match &quot;{query.trim()}&quot;.</p>}
      {results && results.length > 0 && (
        <ul className="divide-y divide-line">
          {results.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-sm">
                <span className="font-semibold">{m.name}</span> <span className="text-xs text-muted">{m.categoryLabel}</span>
                <span className="block text-xs text-muted">{m.subtitle || "No platform"}{m.upc ? ` · already has UPC ${m.upc}` : ""}</span>
              </span>
              <button
                className="btn btn-primary btn-sm"
                disabled={linking !== null}
                onClick={() => {
                  setLinking(m.id);
                  setError(null);
                  startLink(async () => {
                    const r = await linkUpcAction({ productId: m.id, upc });
                    setLinking(null);
                    if (r.ok) onLinked(r.data);
                    else setError(r.error);
                  });
                }}
              >
                {linking === m.id ? "Linking..." : "Link"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <button className="btn btn-ghost btn-sm" onClick={onAddNew}>Not in stock? Add as a new item</button>
      </div>
    </div>
  );
}
