/** Placeholder rows shown while products load, shaped like the real list so nothing jumps. */
export function ProductListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <ul className="card divide-y divide-line" aria-busy="true" aria-label="Loading products">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center justify-between gap-2 px-4 py-3">
          <span className="flex items-center gap-3">
            <span className="h-12 w-12 animate-pulse rounded-md bg-line" />
            <span className="space-y-2">
              <span className="block h-4 w-48 animate-pulse rounded bg-line" />
              <span className="block h-3 w-32 animate-pulse rounded bg-line" />
            </span>
          </span>
          <span className="h-8 w-40 animate-pulse rounded bg-line" />
        </li>
      ))}
    </ul>
  );
}
