"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { buyPriceCents, looksLikeUpc, parsePrice, stackKey } from "@evergreen/core";
import { lookupInventoryAction, priceForLabelAction, receiveIntakeAction } from "../actions";
import { BarcodeLabel, LABELS_PER_SHEET, LabelSheets, type LabelBrand, type SheetLabel } from "./Labels";
import { BuyHint } from "./BuyHint";
import { LinkUpcPanel } from "./LinkUpcPanel";
import { NewItemForm } from "./NewItemForm";
import { useScanAutoSubmit } from "./useScanAutoSubmit";
import { dollars, money, type InventoryMatch, type Platform, type StationSettings } from "./types";

/**
 * Copies being bought in, not yet in stock. Copies share a line only when all three prices match; a line can be
 * split to price copies one by one. buyEachCents is the trade in offer, labelCents is what prints on the sticker,
 * priceCents is the selling price the copies are stocked at.
 */
type IntakeLine = { id: string; match: InventoryMatch; quantity: number; buyEachCents: number; labelCents: number; priceCents: number };
type Receipt = { lines: IntakeLine[]; labeled: boolean };
type Stack = { key: string; primary: InventoryMatch; members: InventoryMatch[] };
/** After saving a price: add a copy to the intake, relabel stock on the shelf, or neither. */
type PricedAction = "intake" | "label" | "save";

const newId = () => crypto.randomUUID();

/**
 * A scan that should go straight into the intake: a barcode or label scan (not a typed title) whose code matched
 * exactly one game (one condition) with a price on file. Anything else waits for the price to be confirmed by hand.
 */
function autoIntakeMatch(code: string, matches: InventoryMatch[]): InventoryMatch | null {
  // The lookup also returns the title's other conditions; only the copies the code itself matched count here.
  const hits = matches.filter((m) => m.sku.toUpperCase() === code.toUpperCase() || (looksLikeUpc(code) && m.upc === code));
  if (!hits.length) return null;
  const stacks = stackMatches(hits);
  if (stacks.length !== 1) return null;
  const m = stacks[0]!.primary;
  const isGame = m.category === "game" || /game/i.test(m.categoryLabel);
  return isGame && m.priceCents > 0 ? m : null;
}

function samePrices(a: Omit<IntakeLine, "id" | "quantity">, b: Omit<IntakeLine, "id" | "quantity">) {
  return a.match.id === b.match.id && a.buyEachCents === b.buyEachCents && a.labelCents === b.labelCents && a.priceCents === b.priceCents;
}

/**
 * Records of the same item (title, platform and condition) shown as one card. The primary is the one that gets
 * priced and restocked: most stock first.
 */
function stackMatches(matches: InventoryMatch[]): Stack[] {
  const groups = new Map<string, InventoryMatch[]>();
  for (const m of matches) {
    const key = stackKey({ name: m.name, category: m.category, condition: m.condition, details: { platform: m.platform ?? undefined } });
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const total = (s: Stack) => s.members.reduce((n, m) => n + m.onHand, 0);
  return [...groups]
    .map(([key, members]) => ({ key, members, primary: [...members].sort((a, b) => b.onHand - a.onHand || a.sku.localeCompare(b.sku))[0]! }))
    .sort((a, b) => total(b) - total(a));
}

type TitleGroup = { key: string; title: InventoryMatch; stacks: Stack[] };

/**
 * Stacks of the same title (name, platform and category) under one heading, one section per condition, so a
 * sealed and a loose copy of a game show as one item with two conditions. Keeps the most-stocked title first.
 */
function groupByTitle(stacks: Stack[]): TitleGroup[] {
  const groups = new Map<string, TitleGroup>();
  for (const st of stacks) {
    const m = st.primary;
    const key = stackKey({ name: m.name, category: m.category, condition: null, details: { platform: m.platform ?? undefined } });
    const group = groups.get(key);
    if (group) group.stacks.push(st);
    else groups.set(key, { key, title: m, stacks: [st] });
  }
  return [...groups.values()];
}

/** State kept in this browser so a refresh does not lose the label queue or the intake. Per business. */
function useStoredState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one time restore from storage
      if (saved) setValue(JSON.parse(saved));
    } catch {}
    loaded.current = true;
  }, [key]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }, [key, value]);
  return [value, setValue] as const;
}

export function ScanStation({ workspaceId, platforms, settings, label }: { workspaceId: string; platforms: Platform[]; settings: StationSettings; label: LabelBrand }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [lastScanned, setLastScanned] = useState("");
  const [matches, setMatches] = useState<InventoryMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [searching, startSearch] = useTransition();
  const [receiving, startReceive] = useTransition();
  const [queue, setQueue] = useStoredState<SheetLabel[]>(`juniper:${workspaceId}:label-queue`, []);
  const [intake, setIntake] = useStoredState<IntakeLine[]>(`juniper:${workspaceId}:intake`, []);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // On by default: a scanned game lands in the intake at its price on file, without pressing Add to intake.
  const [autoIntake, setAutoIntake] = useStoredState<boolean>(`juniper:${workspaceId}:auto-intake`, true);
  const [autoAdded, setAutoAdded] = useState<InventoryMatch | null>(null);
  const [startSlot, setStartSlot] = useState("1");

  const focus = () => inputRef.current?.focus();
  useEffect(focus, []);

  function runLookup(raw: string) {
    const value = raw.trim();
    if (!value) return;
    setError(null);
    setShowNew(false);
    setAutoAdded(null);
    startSearch(async () => {
      const r = await lookupInventoryAction(value);
      if (!r.ok) return setError(r.error);
      setMatches(r.data);
      setLastScanned(value);
      const auto = autoIntake ? autoIntakeMatch(value, r.data) : null;
      if (auto) {
        addToIntake(auto, auto.priceCents);
        setAutoAdded(auto);
      }
      // An unknown UPC is usually a title we have but without its box barcode yet, so linking is offered first.
      if (r.data.length === 0 && !looksLikeUpc(value)) setShowNew(true);
    });
  }

  function addToSheet(m: InventoryMatch, labelCents: number, copies = 1) {
    setQueue((prev) => [...prev, ...Array.from({ length: copies }, () => ({ id: newId(), name: m.name, priceCents: labelCents, sku: m.sku }))]);
    focus();
  }

  const defaultBuy = (m: InventoryMatch) => buyPriceCents(settings.buyTiers, m.marketValueCents ?? m.priceCents) ?? 0;

  function addToIntake(m: InventoryMatch, labelCents: number) {
    setReceipt(null);
    const copy = { match: m, buyEachCents: defaultBuy(m), labelCents, priceCents: m.priceCents };
    setIntake((prev) => {
      const same = prev.find((l) => samePrices(l, copy));
      if (!same) return [...prev, { ...copy, id: newId(), quantity: 1 }];
      return prev.map((l) => (l === same ? { ...l, match: m, quantity: l.quantity + 1 } : l));
    });
    focus();
  }

  /** Takes back the copy a scan added on its own. */
  function undoAutoAdd(m: InventoryMatch) {
    setIntake((prev) => {
      const i = prev.findLastIndex((l) => l.match.id === m.id && l.priceCents === m.priceCents && l.labelCents === m.priceCents);
      if (i < 0) return prev;
      const line = prev[i]!;
      return line.quantity > 1 ? prev.map((l, k) => (k === i ? { ...l, quantity: l.quantity - 1 } : l)) : prev.filter((_, k) => k !== i);
    });
    setAutoAdded(null);
    focus();
  }

  const updateLine = (id: string, changes: Partial<IntakeLine>) => setIntake((prev) => prev.map((l) => (l.id === id ? { ...l, ...changes } : l)));
  const splitLine = (id: string) =>
    setIntake((prev) => prev.flatMap((l) => (l.id === id ? Array.from({ length: l.quantity }, (_, i) => ({ ...l, id: i === 0 ? l.id : newId(), quantity: 1 })) : [l])));

  function completeIntake(withLabels: boolean) {
    setError(null);
    startReceive(async () => {
      const r = await receiveIntakeAction({ lines: intake.map((l) => ({ productId: l.match.id, quantity: l.quantity, priceCents: l.priceCents })) });
      if (!r.ok) {
        setError(`${r.error} Nothing was added.`);
        return focus();
      }
      // A copy priced differently from its item lands on its own record with its own SKU.
      const lines = intake.map((l, i) => ({ ...l, match: r.data[i] ?? l.match }));
      if (withLabels) for (const l of lines) addToSheet(l.match, l.labelCents, l.quantity);
      setReceipt({ lines, labeled: withLabels });
      setIntake([]);
      if (lastScanned) {
        const again = await lookupInventoryAction(lastScanned);
        if (again.ok) setMatches(again.data);
      }
      focus();
    });
  }

  const firstSlot = Math.min(Math.max(Number.parseInt(startSlot, 10) || 1, 1), LABELS_PER_SHEET);
  const sheetCount = Math.ceil((queue.length + firstSlot - 1) / LABELS_PER_SHEET);
  const intakeCount = intake.reduce((n, l) => n + l.quantity, 0);
  const intakeBuy = intake.reduce((n, l) => n + l.buyEachCents * l.quantity, 0);
  const intakeSell = intake.reduce((n, l) => n + l.priceCents * l.quantity, 0);

  // Scanners that do not send Enter after a code still trigger the lookup.
  const scanner = useScanAutoSubmit((value) => {
    runLookup(value);
    setCode("");
  });

  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-muted">
        Scan a box barcode, scan one of your labels, or type a title. Confirm the price guide value to set the sticker and buy price, then add the copy to the intake. When you are done, add the whole intake to stock and print its labels.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={autoIntake} onChange={(e) => setAutoIntake(e.target.checked)} />
        Add scanned games to the intake automatically
      </label>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          scanner.cancel();
          runLookup(code);
          setCode("");
        }}
      >
        <input
          ref={inputRef}
          className="input flex-1 text-lg"
          placeholder="Scan a barcode or type a title"
          aria-label="Scan a barcode or type a title"
          value={code}
          autoComplete="off"
          onChange={(e) => {
            setCode(e.target.value);
            scanner.track(e.target.value);
          }}
        />
        <button className="btn btn-primary" disabled={searching}>{searching ? "Looking..." : "Look up"}</button>
      </form>

      {error && <p role="alert" className="card border-red-400 p-3 text-sm">{error}</p>}

      {autoAdded && (
        <div role="status" className="card flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <span>
            Added <strong>{autoAdded.name}</strong> to the intake at {money(autoAdded.priceCents)}. Change its prices in the intake below if needed.
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => undoAutoAdd(autoAdded)}>Undo</button>
        </div>
      )}

      {matches?.length === 0 && looksLikeUpc(lastScanned) && !showNew && (
        <>
          <p className="card p-3 text-sm">Nothing has UPC {lastScanned} yet. Link it to the title it belongs to, or add it as a new item.</p>
          <LinkUpcPanel key={lastScanned} upc={lastScanned} onLinked={(m) => { setMatches(m); focus(); }} onAddNew={() => setShowNew(true)} />
        </>
      )}

      {showNew && (
        <>
          {matches?.length === 0 && <p className="card p-3 text-sm">Nothing matches &quot;{lastScanned}&quot;. Add it as a new item below.</p>}
          <NewItemForm
            key={lastScanned}
            initialTitle={looksLikeUpc(lastScanned) ? "" : lastScanned}
            initialUpc={looksLikeUpc(lastScanned) ? lastScanned : ""}
            platforms={platforms}
            settings={settings}
            onCreated={(created, { print }) => {
              setShowNew(false);
              setMatches([created]);
              if (print) addToSheet(created, created.priceCents, created.onHand);
              else focus();
            }}
            onCancel={() => {
              setShowNew(false);
              focus();
            }}
          />
        </>
      )}

      {matches && matches.length > 0 && !showNew && (
        <div className="flex justify-end">
          <button className="btn btn-ghost btn-sm" onClick={() => setShowNew(true)}>Not listed? Add as a new item</button>
        </div>
      )}

      {matches && matches.length > 0 && (
        <div className="space-y-3">
          {groupByTitle(stackMatches(matches)).map((group) => (
            <div key={group.key} className="card space-y-4 p-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-lg font-semibold">{group.title.name}</span>
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs">{group.title.categoryLabel}</span>
                </div>
                <p className="text-sm text-muted">{group.title.subtitle || "No platform"}</p>
                <p className="mt-1 text-sm">
                  {group.stacks.reduce((n, st) => n + st.members.reduce((k, m) => k + m.onHand, 0), 0)} in stock
                  {group.stacks.length > 1 && ` across ${group.stacks.length} conditions`}
                </p>
              </div>
              {group.stacks.map((stack) => (
                <MatchCard
                  key={stack.key + stack.primary.id}
                  stack={stack}
                  brand={label}
                  settings={settings}
                  scannedCode={lastScanned}
                  inIntake={intake.filter((l) => stack.members.some((m) => m.id === l.match.id)).reduce((n, l) => n + l.quantity, 0)}
                  onError={setError}
                  onPriced={(updated, action, labelCents) => {
                    const ids = new Set(stack.members.map((m) => m.id));
                    // The rest of the stack was repriced with it.
                    setMatches((prev) => prev?.map((m) => (m.id === updated.id ? updated : ids.has(m.id) ? { ...m, priceCents: updated.priceCents, marketValueCents: updated.marketValueCents } : m)) ?? prev);
                    if (action === "intake") addToIntake(updated, labelCents);
                    else if (action === "label") addToSheet(updated, labelCents);
                    else focus();
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      )}

      {receipt && (
        <div role="status" className="card space-y-1 p-4 text-sm">
          <div className="flex items-start justify-between">
            <p className="font-semibold">Added {receipt.lines.reduce((n, l) => n + l.quantity, 0)} to stock</p>
            <button className="btn btn-ghost btn-sm" onClick={() => setReceipt(null)} aria-label="Close">Close</button>
          </div>
          {receipt.lines.map((l) => (
            <p key={l.id}>{l.quantity} x {l.match.name} at {money(l.priceCents)} · buy {money(l.buyEachCents * l.quantity)} · now {l.match.onHand} in stock</p>
          ))}
          <p className="pt-1 font-semibold">Buy total {money(receipt.lines.reduce((n, l) => n + l.buyEachCents * l.quantity, 0))}</p>
          {receipt.labeled && <p>Labels are queued below.</p>}
        </div>
      )}

      <section className="card space-y-3 p-4" aria-label="Intake">
        <div>
          <h2 className="font-semibold">Intake</h2>
          <p className="text-sm text-muted">Copies you are buying in. Nothing is added to stock until you confirm.</p>
        </div>
        {intake.length === 0 ? (
          <p className="text-sm text-muted">Nothing scanned in yet.</p>
        ) : (
          intake.map((l) => (
            <IntakeRow key={l.id} line={l} tierBuy={defaultBuy(l.match)} onChange={(c) => updateLine(l.id, c)} onSplit={() => splitLine(l.id)} onRemove={() => setIntake((prev) => prev.filter((x) => x.id !== l.id))} />
          ))
        )}
        <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
          <div>
            <p className="font-bold">Buy total {money(intakeBuy)}</p>
            <p className="text-xs text-muted">{intakeCount} item{intakeCount === 1 ? "" : "s"} · {money(intakeSell)} at selling price</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {intake.length > 0 && <button className="btn btn-ghost" disabled={receiving} onClick={() => setIntake([])}>Clear</button>}
            <button className="btn btn-soft" disabled={!intake.length || receiving} onClick={() => completeIntake(false)}>Add without labels</button>
            <button className="btn btn-primary" disabled={!intake.length || receiving} onClick={() => completeIntake(true)}>{receiving ? "Adding..." : "Add to stock and print labels"}</button>
          </div>
        </div>
      </section>

      <section className="card space-y-3 p-4" aria-label="Label sheet">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Label sheet</h2>
            <p className="text-sm text-muted">
              {queue.length} label{queue.length === 1 ? "" : "s"} queued{queue.length > 0 && ` · ${sheetCount} sheet${sheetCount === 1 ? "" : "s"}`} · 30 per sheet, 1&quot; x 2 5/8&quot; (Avery 5160)
            </p>
          </div>
          {queue.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setQueue([])}>Clear</button>}
        </div>
        {queue.length > 0 && (
          <ol className="space-y-1 text-sm">
            {queue.map((l, i) => (
              <li key={l.id} className="flex items-center justify-between gap-2">
                <span className="truncate"><span className="text-xs text-muted">{i + firstSlot}.</span> {l.name}</span>
                <span className="flex items-center gap-2">
                  {money(l.priceCents)}
                  <button className="btn btn-ghost btn-sm" aria-label={`Remove ${l.name}`} onClick={() => setQueue((prev) => prev.filter((x) => x.id !== l.id))}>Remove</button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-40">
            <span className="label">Start at slot</span>
            <input className="input" type="number" min={1} max={LABELS_PER_SHEET} value={startSlot} onChange={(e) => setStartSlot(e.target.value)} />
          </label>
          <button className="btn btn-primary" disabled={!queue.length} onClick={() => window.print()}>Print sheet</button>
        </div>
        <p className="text-xs text-muted">Skip stickers already used on the first sheet with Start at slot. Print at 100% (Actual size) with margins set to None so labels line up.</p>
      </section>

      <LabelSheets labels={queue} startSlot={firstSlot} brand={label} />
    </div>
  );
}

function MoneyInput({ label, cents, onCents, className = "w-28" }: { label: string; cents: number; onCents: (c: number) => void; className?: string }) {
  const [text, setText] = useState(dollars(cents));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follow outside changes (reset buttons)
    if (parsePrice(text) !== cents) setText(dollars(cents));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the value changes from outside
  }, [cents]);
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      <input
        className="input"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const c = parsePrice(e.target.value);
          if (c != null) onCents(c);
        }}
      />
    </label>
  );
}

function IntakeRow({ line, tierBuy, onChange, onSplit, onRemove }: { line: IntakeLine; tierBuy: number; onChange: (c: Partial<IntakeLine>) => void; onSplit: () => void; onRemove: () => void }) {
  const m = line.match;
  return (
    <div className="space-y-2 rounded-md border border-line p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">{m.name}</span>
          <span className="text-xs text-muted">{[m.condition, m.subtitle || m.categoryLabel].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="flex items-center gap-1">
          <span className="text-sm font-semibold">{money(line.buyEachCents * line.quantity)}</span>
          <button className="btn btn-ghost btn-sm" aria-label={`Remove ${m.name}`} onClick={onRemove}>Remove</button>
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <MoneyInput label="Buy each" cents={line.buyEachCents} onCents={(c) => onChange({ buyEachCents: c })} />
        <MoneyInput label="Sticker" cents={line.labelCents} onCents={(c) => onChange({ labelCents: c })} />
        <MoneyInput
          label="Selling price"
          cents={line.priceCents}
          // A sticker that matched the selling price keeps matching it.
          onCents={(c) => onChange(line.labelCents === line.priceCents ? { priceCents: c, labelCents: c } : { priceCents: c })}
        />
        <label className="block w-20">
          <span className="label">Copies</span>
          <input className="input" type="number" min={1} value={line.quantity} onChange={(e) => onChange({ quantity: Math.max(1, Number.parseInt(e.target.value, 10) || 1) })} />
        </label>
        {line.quantity > 1 && <button className="btn btn-ghost btn-sm" onClick={onSplit}>Price each copy</button>}
      </div>
      {(line.buyEachCents !== tierBuy || line.priceCents !== m.priceCents) && (
        <p className="text-xs text-muted">
          {line.buyEachCents !== tierBuy && <button className="underline" onClick={() => onChange({ buyEachCents: tierBuy })}>Reset buy to {money(tierBuy)}</button>}
          {line.buyEachCents !== tierBuy && line.priceCents !== m.priceCents && " · "}
          {line.priceCents !== m.priceCents && <>Stocked separately from the {money(m.priceCents)} copies</>}
        </p>
      )}
    </div>
  );
}

function MatchCard({
  stack,
  brand,
  settings,
  scannedCode,
  inIntake,
  onPriced,
  onError,
}: {
  stack: Stack;
  brand: LabelBrand;
  settings: StationSettings;
  scannedCode: string;
  inIntake: number;
  onPriced: (m: InventoryMatch, action: PricedAction, labelCents: number) => void;
  onError: (msg: string) => void;
}) {
  const m = stack.primary;
  const total = stack.members.reduce((n, x) => n + x.onHand, 0);
  const upc = stack.members.find((x) => x.upc)?.upc;
  // Until a price guide is wired in, the price on file is the starting value.
  const [value, setValue] = useState(dollars(m.marketValueCents ?? (m.priceCents > 0 ? m.priceCents : null)));
  const [custom, setCustom] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const valueCents = parsePrice(value) || null;
  // The sticker is the price guide value unless overridden here. An override only changes the label.
  const customCents = custom !== null ? parsePrice(custom) || null : null;
  const labelCents = customCents ?? valueCents ?? m.priceCents;

  function priced(action: PricedAction) {
    if (!valueCents) return;
    start(async () => {
      const r = await priceForLabelAction({ productId: m.id, marketValueCents: valueCents, scannedCode, stackedIds: stack.members.map((x) => x.id) });
      if (!r.ok) return onError(r.error);
      onPriced(r.data, action, labelCents);
    });
  }

  return (
    <section className="space-y-3 rounded-lg border border-line p-4" aria-label={m.condition ?? "No condition set"}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold uppercase text-accent">{m.condition ?? "No condition set"}</span>
          {inIntake > 0 && <span className="rounded-full bg-sage/20 px-2 py-0.5 text-xs">{inIntake} in intake</span>}
          {!m.active && <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs">Hidden</span>}
        </div>
        <p className="mt-1 text-sm">
          Price now {money(m.priceCents)} · {total} in stock{stack.members.length > 1 && <span className="text-muted"> ({stack.members.length} records stacked)</span>}
        </p>
        <p className="text-xs text-muted">{m.sku}{upc ? ` · UPC ${upc}` : ""}</p>
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          priced("intake");
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-44">
            <span className="label">Price guide value</span>
            <input className="input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <label className="block w-44">
            <span className="label">Sticker price{custom !== null ? " (label only)" : ""}</span>
            <input className="input" inputMode="decimal" value={custom ?? dollars(valueCents)} onChange={(e) => setCustom(e.target.value)} />
          </label>
          {custom !== null && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCustom(null)}>Use price guide value</button>}
        </div>
        <BuyHint tiers={settings.buyTiers} marketValueCents={valueCents} />
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={!valueCents || saving}>Add to intake</button>
          <button type="button" className="btn btn-soft" disabled={!valueCents || saving} onClick={() => priced("label")}>Label only</button>
          <button type="button" className="btn btn-ghost" disabled={!valueCents || saving} onClick={() => priced("save")}>Save price</button>
        </div>
        <p className="text-xs text-muted">Label only reprints a sticker for a copy already on the shelf without changing stock.</p>
      </form>
      <div className="overflow-x-auto">
        <BarcodeLabel label={{ name: m.name, priceCents: labelCents, sku: m.sku }} brand={brand} />
      </div>
    </section>
  );
}
