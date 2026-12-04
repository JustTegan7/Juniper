import Link from "next/link";

/** Scan station and eBay sit side by side under Inventory. */
export function InventoryTabs({ current }: { current: "scan" | "ebay" }) {
  const tabs = [
    { key: "scan", href: "/inventory/scan", label: "Scan station" },
    { key: "ebay", href: "/inventory/ebay", label: "eBay" },
  ] as const;
  return (
    <nav aria-label="Inventory" className="flex gap-2">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} className={`btn btn-sm ${current === t.key ? "btn-primary" : "btn-soft"}`} aria-current={current === t.key ? "page" : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
