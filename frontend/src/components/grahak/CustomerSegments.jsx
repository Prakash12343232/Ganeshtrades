import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend
} from 'recharts';

export default function CustomerSegments({ segmentScores = [], segmentSummary = [] }) {
  const rows = segmentScores.length > 0 ? segmentScores : segmentSummary;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
        {rows.map(seg => (
          <div key={seg.segment || seg.key} className="bg-navy-900 border border-navy-800 rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-300 uppercase tracking-wide">{seg.label}</span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-200">{seg.count}</span>
            </div>
            {seg.overallUxScore !== undefined ? (
              <>
                <div className="text-2xl font-extrabold text-white">{seg.overallUxScore}</div>
                <div className="text-[11px] text-slate-400">
                  Buy {seg.wouldPurchaseCount} · Hes {seg.hesitantCount} · Abn {seg.wouldAbandonCount}
                </div>
                {seg.topObjection && (
                  <p className="text-[11px] text-amber-200/80 line-clamp-2 pt-1 border-t border-navy-800">
                    {seg.topObjection}
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="text-lg font-bold text-white">₹{seg.avgBudget?.toLocaleString('en-IN') || 0}</div>
                <div className="text-[11px] text-slate-400">
                  Avg budget · Maps to <code>{seg.mappedCustomerType}</code>
                </div>
              </>
            )}
          </div>
        ))}
      </div>

      {segmentScores.length > 0 && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold text-white mb-4">Segment Dimension Comparison (Estimated)</h3>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={segmentScores}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="label" stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 10, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="pricingClarityScore" name="Pricing Clarity" fill="#34d399" radius={[4, 4, 0, 0]} />
                <Bar dataKey="deliveryInfoScore" name="Delivery Info" fill="#60a5fa" radius={[4, 4, 0, 0]} />
                <Bar dataKey="checkoutUsabilityScore" name="Checkout Usability" fill="#a78bfa" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}
