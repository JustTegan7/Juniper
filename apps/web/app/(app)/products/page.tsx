import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { isManager } from "@evergreen/core";
import { getCtx, requireModule, type Ctx } from "../../../lib/services/ctx";
import { searchProducts } from "../../../lib/services/products";
import { AddProduct, ProductManager } from "./ProductManager";
import { ProductListSkeleton } from "./ProductListSkeleton";

export const metadata: Metadata = { title: "Products" };

type Search = { q?: string | string[]; page?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const ctx = await getCtx();
  requireModule(ctx, "shop");
  if (!isManager(ctx.role)) redirect("/today");
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 100);
  const page = Math.max(1, Math.floor(Number(one(sp.page)) || 1));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-3xl font-bold">Products</h1>
        <AddProduct />
      </div>
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} className="input" placeholder="Search or scan a SKU, barcode or name" aria-label="Search products" autoComplete="off" />
        <button className="btn btn-soft">Search</button>
        {q && <Link href="/products" className="btn btn-ghost">Clear</Link>}
      </form>
      {/* The key makes a new search show the placeholder rows instead of the old results. */}
      <Suspense key={`${q}|${page}`} fallback={<ProductListSkeleton />}>
        <Results ctx={ctx} q={q} page={page} />
      </Suspense>
    </div>
  );
}

async function Results({ ctx, q, page }: { ctx: Ctx; q: string; page: number }) {
  const { rows, total, pageSize } = await searchProducts(ctx, { q, page });
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => `/products?${new URLSearchParams({ ...(q ? { q } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  if (!rows.length) {
    return (
      <p className="card p-4 text-muted">
        {total > 0 ? <>No more products here. <Link href={href(1)} className="underline">Back to the first page</Link></> : q ? "No products match that search." : "No products yet."}
      </p>
    );
  }
  const first = (page - 1) * pageSize + 1;
  return (
    <div className="space-y-3">
      <ProductManager products={rows} />
      <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="Pages">
        <span className="text-muted">
          Showing {first.toLocaleString()} to {(first + rows.length - 1).toLocaleString()} of {total.toLocaleString()}
        </span>
        <span className="flex items-center gap-2">
          {page > 1 && <Link href={href(page - 1)} className="btn btn-soft btn-sm">Previous</Link>}
          <span className="text-muted">Page {page} of {pages.toLocaleString()}</span>
          {page < pages && <Link href={href(page + 1)} className="btn btn-soft btn-sm">Next</Link>}
        </span>
      </nav>
    </div>
  );
}
