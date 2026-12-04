"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import JsBarcode from "jsbarcode";

/** Avery 5160: 3 columns by 10 rows of 1" x 2-5/8" labels. */
export const LABELS_PER_SHEET = 30;

export type SheetLabel = { id: string; name: string; priceCents: number; sku: string };
export type LabelBrand = { businessName: string; logoUrl: string | null };

/** Price on the sticker with no dollar sign, like the store's existing labels. */
const stickerPrice = (cents: number) => (cents / 100).toFixed(2);

export function Code128({ value, height = 40, className }: { value: string; height?: number; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) JsBarcode(ref.current, value, { format: "CODE128", displayValue: false, height, margin: 8 });
  }, [value, height]);
  return <svg ref={ref} className={className} role="img" aria-label={`Barcode for ${value}`} />;
}

/** One sticker: logo (or business name) and price, then the title, then the barcode. */
export function BarcodeLabel({ label, brand }: { label: Omit<SheetLabel, "id">; brand: LabelBrand }) {
  return (
    <div className="sticker-label">
      <div className="sticker-label__header">
        {brand.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={brand.logoUrl} alt={brand.businessName} className="sticker-label__logo" />
        ) : (
          <span className="sticker-label__business">{brand.businessName}</span>
        )}
        <span className="sticker-label__price">{stickerPrice(label.priceCents)}</span>
      </div>
      <div className="sticker-label__name">{label.name}</div>
      <Code128 value={label.sku} className="sticker-label__barcode" />
    </div>
  );
}

const noop = () => () => {};

/** Print only sheets, portaled to <body> so the print styles can hide the rest of the page. */
export function LabelSheets({ labels, startSlot, brand }: { labels: SheetLabel[]; startSlot: number; brand: LabelBrand }) {
  const isClient = useSyncExternalStore(noop, () => true, () => false);
  if (!isClient || labels.length === 0) return null;
  const slots: (SheetLabel | null)[] = [...Array<null>(Math.max(0, startSlot - 1)).fill(null), ...labels];
  const sheets: (SheetLabel | null)[][] = [];
  for (let i = 0; i < slots.length; i += LABELS_PER_SHEET) sheets.push(slots.slice(i, i + LABELS_PER_SHEET));
  return createPortal(
    <div className="label-print-root">
      {sheets.map((sheet, i) => (
        <div key={i} className="label-sheet">
          {sheet.map((l, slot) => (
            <div key={slot}>{l && <BarcodeLabel label={l} brand={brand} />}</div>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
