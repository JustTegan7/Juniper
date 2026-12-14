"use client";

import { useEffect, useRef } from "react";

/** Scanners type each character within a few ms; people rarely go under about 80ms. */
const MAX_KEY_GAP_MS = 50;
/** How long the box must sit idle after a burst before the scan counts as finished. */
const IDLE_MS = 100;
/** Shortest code worth sending on its own (UPC-E is 8 digits; minted SKUs are longer). */
const MIN_LENGTH = 6;

/**
 * Catches barcode scanner input that arrives without a trailing Enter and calls `onScan` once the burst ends.
 * Call `track(value)` from the input's onChange and `cancel()` when the form submits normally.
 * Pasted text and normal typing are left alone.
 */
export function useScanAutoSubmit(onScan: (value: string) => void) {
  const onScanRef = useRef(onScan);
  const state = useRef({ lastAt: 0, prevLength: 0, burstStart: -1, timer: undefined as ReturnType<typeof setTimeout> | undefined });

  useEffect(() => {
    onScanRef.current = onScan;
  });
  useEffect(() => () => clearTimeout(state.current.timer), []);

  function cancel() {
    const s = state.current;
    clearTimeout(s.timer);
    s.burstStart = -1;
    s.prevLength = 0;
  }

  function track(value: string) {
    const s = state.current;
    const now = performance.now();
    clearTimeout(s.timer);
    const typedOneChar = value.length === s.prevLength + 1;
    if (!typedOneChar) s.burstStart = -1;
    else if (now - s.lastAt > MAX_KEY_GAP_MS) s.burstStart = s.prevLength;
    s.lastAt = now;
    s.prevLength = value.length;
    // Only when the whole value came from one fast burst.
    if (s.burstStart === 0 && value.trim().length >= MIN_LENGTH) {
      s.timer = setTimeout(() => {
        cancel();
        onScanRef.current(value);
      }, IDLE_MS);
    }
  }

  return { track, cancel };
}
