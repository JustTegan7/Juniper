import { ProductListSkeleton } from "./ProductListSkeleton";

/** Shown the moment someone opens Products, before the page has checked who they are. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold">Products</h1>
      <div className="h-11 animate-pulse rounded-md bg-line" />
      <ProductListSkeleton />
    </div>
  );
}
