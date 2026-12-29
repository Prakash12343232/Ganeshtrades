export function SkeletonBox({ className = '' }) {
  return (
    <div
      aria-hidden="true"
      className={`gt-skeleton animate-pulse bg-slate-200/80 dark:bg-navy-800/80 rounded-lg ${className}`}
    />
  );
}

export function ProductCardSkeleton() {
  return (
    <div
      data-testid="product-skeleton"
      className="bg-white dark:bg-navy-900 rounded-2xl border border-slate-200 dark:border-navy-800 overflow-hidden animate-pulse shadow-sm"
    >
      <div className="h-44 bg-slate-100 dark:bg-navy-950" />
      <div className="p-4 space-y-3">
        <div className="h-4 bg-slate-200 dark:bg-navy-800 rounded w-3/4" />
        <div className="h-3 bg-slate-200 dark:bg-navy-800 rounded w-1/2" />
        <div className="flex items-center justify-between pt-2">
          <div className="h-5 bg-slate-200 dark:bg-navy-800 rounded w-16" />
          <div className="h-8 w-8 bg-slate-200 dark:bg-navy-800 rounded-lg" />
        </div>
      </div>
    </div>
  );
}

export function ProductGridSkeleton({ count = 8, className = 'mobile-product-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4' }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading products" className={className}>
      {Array.from({ length: count }).map((_, i) => (
        <ProductCardSkeleton key={i} />
      ))}
    </div>
  );
}

export function CategoryGridSkeleton({ count = 6 }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading categories"
      className="mobile-category-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="flex flex-col items-center p-4 bg-white dark:bg-navy-900 rounded-2xl border border-slate-200 dark:border-navy-800 animate-pulse"
        >
          <div className="w-10 h-10 rounded-xl bg-slate-200 dark:bg-navy-800 mb-2" />
          <div className="h-3.5 w-20 bg-slate-200 dark:bg-navy-800 rounded mb-1" />
          <div className="h-3 w-12 bg-slate-200 dark:bg-navy-800 rounded" />
        </div>
      ))}
    </div>
  );
}

export function StatGridSkeleton({ count = 4, cols = 'grid-cols-2 md:grid-cols-4', variant = 'dark' }) {
  const cardCls = variant === 'light'
    ? 'bg-white border border-gray-100 rounded-xl p-4 shadow-sm'
    : 'bg-navy-900 border border-navy-800 rounded-2xl p-5';
  const barCls = variant === 'light' ? 'bg-gray-200' : 'bg-navy-800';
  return (
    <div role="status" aria-busy="true" aria-label="Loading summary metrics" className={`grid ${cols} gap-4`}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={`${cardCls} animate-pulse space-y-3`}>
          <div className={`w-10 h-10 rounded-xl ${barCls}`} />
          <div className={`h-7 w-20 rounded ${barCls}`} />
          <div className={`h-3.5 w-24 rounded ${barCls}`} />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 5, cols = 6, variant = 'dark' }) {
  const wrapCls = variant === 'light'
    ? 'bg-white border border-gray-100 rounded-2xl overflow-hidden shadow-sm'
    : 'bg-navy-900 border border-navy-800 rounded-2xl overflow-hidden';
  const headCls = variant === 'light' ? 'bg-gray-50 border-b border-gray-100' : 'bg-navy-950 border-b border-navy-800';
  const rowCls = variant === 'light' ? 'border-b border-gray-100' : 'border-b border-navy-800/60';
  const barCls = variant === 'light' ? 'bg-gray-200' : 'bg-navy-800';

  return (
    <div role="status" aria-busy="true" aria-label="Loading table data" className={wrapCls} data-testid="table-skeleton">
      <div className={`grid gap-4 px-4 py-3 ${headCls}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {Array.from({ length: cols }).map((_, c) => (
          <div key={c} className={`h-3.5 rounded ${barCls} animate-pulse`} />
        ))}
      </div>
      <div className="divide-y divide-transparent">
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={r}
            className={`grid gap-4 px-4 py-3.5 items-center animate-pulse ${rowCls}`}
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: cols }).map((_, c) => (
              <div
                key={c}
                className={`h-4 rounded ${barCls}`}
                style={{ width: c === 0 ? '80%' : c === cols - 1 ? '60%' : '90%' }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardListSkeleton({ count = 4, variant = 'dark' }) {
  const cardCls = variant === 'light'
    ? 'bg-white border border-gray-100 rounded-2xl p-5 shadow-sm'
    : 'bg-navy-900 border border-navy-800 rounded-2xl p-5';
  const barCls = variant === 'light' ? 'bg-gray-200' : 'bg-navy-800';

  return (
    <div role="status" aria-busy="true" aria-label="Loading items" className="space-y-3" data-testid="card-list-skeleton">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={`${cardCls} animate-pulse space-y-3`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 flex-1 min-w-0">
              <div className={`w-10 h-10 rounded-xl shrink-0 ${barCls}`} />
              <div className="space-y-2 flex-1 min-w-0">
                <div className={`h-4 w-44 max-w-full rounded ${barCls}`} />
                <div className={`h-3 w-28 max-w-full rounded ${barCls}`} />
              </div>
            </div>
            <div className={`h-6 w-20 rounded-full shrink-0 ${barCls}`} />
          </div>
          <div className={`h-3 w-3/4 rounded ${barCls}`} />
        </div>
      ))}
    </div>
  );
}

export function DetailPageSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading details" className="space-y-6 animate-pulse" data-testid="detail-skeleton">
      <div className="bg-navy-900 rounded-3xl border border-navy-800 overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-2">
          <div className="p-6 md:p-8 bg-navy-950 border-b lg:border-b-0 lg:border-r border-navy-800">
            <div className="h-72 md:h-96 w-full rounded-2xl bg-navy-800/70" />
          </div>
          <div className="p-6 md:p-10 space-y-4">
            <div className="flex gap-2">
              <div className="h-6 w-24 rounded-full bg-navy-800" />
              <div className="h-6 w-20 rounded-full bg-navy-800" />
            </div>
            <div className="h-8 w-3/4 rounded-xl bg-navy-800" />
            <div className="h-4 w-full rounded bg-navy-800" />
            <div className="h-4 w-5/6 rounded bg-navy-800" />
            <div className="h-24 w-full rounded-2xl bg-navy-800/70 mt-4" />
            <div className="flex gap-3 pt-4">
              <div className="h-12 w-32 rounded-xl bg-navy-800" />
              <div className="h-12 flex-1 rounded-xl bg-navy-800" />
            </div>
          </div>
        </div>
      </div>
      <div className="bg-navy-900 rounded-3xl border border-navy-800 p-6 space-y-4">
        <div className="h-6 w-48 rounded bg-navy-800" />
        <div className="h-28 w-full rounded-2xl bg-navy-950" />
      </div>
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading dashboard" className="space-y-6 animate-pulse" data-testid="dashboard-skeleton">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 space-y-4">
        <div className="h-5 w-40 rounded bg-navy-800" />
        <div className="flex gap-8 flex-wrap">
          <div className="space-y-2">
            <div className="h-8 w-16 rounded bg-navy-800" />
            <div className="h-3.5 w-24 rounded bg-navy-800" />
          </div>
          <div className="space-y-2">
            <div className="h-8 w-28 rounded bg-navy-800" />
            <div className="h-3.5 w-24 rounded bg-navy-800" />
          </div>
        </div>
      </div>
      <StatGridSkeleton count={8} cols="grid-cols-2 md:grid-cols-4" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 h-80" />
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 h-80" />
      </div>
    </div>
  );
}

export function AppShellSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading Ganesh Trades"
      data-testid="app-loading-skeleton"
      className="min-h-screen bg-navy-950 text-slate-100 flex flex-col"
    >
      <div className="h-16 border-b border-navy-800 bg-navy-900/90 px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-3 animate-pulse">
          <div className="w-10 h-10 rounded-xl bg-navy-800" />
          <div className="h-4 w-28 rounded bg-navy-800 hidden sm:block" />
        </div>
        <div className="flex items-center gap-2 animate-pulse">
          <div className="w-9 h-9 rounded-xl bg-navy-800" />
          <div className="w-9 h-9 rounded-xl bg-navy-800" />
          <div className="w-20 h-9 rounded-xl bg-navy-800" />
        </div>
      </div>
      <div className="max-w-7xl mx-auto w-full p-4 sm:p-6 space-y-6 flex-1 animate-pulse">
        <div className="h-44 sm:h-56 rounded-3xl bg-navy-900 border border-navy-800" />
        <StatGridSkeleton count={4} cols="grid-cols-2 md:grid-cols-4" />
        <TableSkeleton rows={4} cols={4} />
      </div>
    </div>
  );
}
