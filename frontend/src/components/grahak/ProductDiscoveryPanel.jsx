export default function ProductDiscoveryPanel({ catalogSnapshot, results = [] }) {
  const stats = catalogSnapshot?.catalogStats;
  const easyCount = results.filter(r => r.productDiscovery?.difficulty === 'easy').length;
  const modCount = results.filter(r => r.productDiscovery?.difficulty === 'moderate').length;
  const diffCount = results.filter(r => r.productDiscovery?.difficulty === 'difficult').length;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Catalog Source</div>
          <div className="text-lg font-bold text-white mt-1 capitalize">{(catalogSnapshot?.source || 'not_run').replaceAll('_', ' ')}</div>
          <div className="text-[11px] text-slate-500 mt-1">{stats?.totalProducts ?? 0} inspected SKUs</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">In Stock / Out of Stock</div>
          <div className="text-lg font-bold text-emerald-300 mt-1">{stats?.inStockCount ?? 0} / <span className="text-rose-300">{stats?.outOfStockCount ?? 0}</span></div>
          <div className="text-[11px] text-slate-500 mt-1">Loose: {stats?.looseCount ?? 0} · Fixed: {stats?.fixedCount ?? 0}</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Images Coverage</div>
          <div className="text-lg font-bold text-purple-300 mt-1">{stats?.withImageCount ?? 0} with image</div>
          <div className="text-[11px] text-slate-500 mt-1">{stats?.missingImageCount ?? 0} missing image</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Discovery Difficulty (Sim.)</div>
          <div className="text-sm font-bold text-white mt-2">
            <span className="text-emerald-300">{easyCount} Easy</span> · <span className="text-amber-300">{modCount} Mod</span> · <span className="text-rose-300">{diffCount} Hard</span>
          </div>
        </div>
      </div>

      {stats?.categories?.length > 0 && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold text-white mb-3">Inspected Categories</h3>
          <div className="flex flex-wrap gap-2">
            {stats.categories.map(cat => (
              <span key={cat.name} className="px-3 py-1 rounded-full text-xs bg-navy-950 border border-navy-800 text-slate-200">
                {cat.name} <strong className="text-emerald-300 ml-1">{cat.count}</strong>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
