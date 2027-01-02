const STATUS_BADGE = {
  passed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30'
};

export default function PricingAnalysisPanel({ catalogSnapshot }) {
  const checks = (catalogSnapshot?.checks || []).filter(c =>
    ['loose_weight_pricing', 'customer_tier_pricing', 'cart_display_parity', 'overdue_khata_policy', 'inventory_moq_rules', 'catalog_security'].includes(c.area)
  );
  const findings = catalogSnapshot?.findings || [];

  return (
    <div className="space-y-5">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2">
        <h3 className="text-sm font-bold text-white">Verified Ganesh Trades Pricing &amp; Rule Findings</h3>
        {findings.length === 0 ? (
          <p className="text-xs text-slate-400">Run a simulation to execute verified business-rule checks.</p>
        ) : (
          <ul className="space-y-1.5 text-xs text-amber-200 list-disc pl-5">
            {findings.map((f, i) => <li key={i}>{f}</li>)}
          </ul>
        )}
      </div>

      <div className="bg-navy-900 border border-navy-800 rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-navy-950 text-slate-400 uppercase tracking-wider">
            <tr>
              <th className="px-4 py-3">Rule</th>
              <th className="px-4 py-3">Verification</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Observed Behaviour</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-800 text-slate-200">
            {checks.map(c => (
              <tr key={c.id}>
                <td className="px-4 py-3 font-mono text-purple-300">{c.id}</td>
                <td className="px-4 py-3 font-semibold">{c.title}</td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border uppercase ${STATUS_BADGE[c.status] || STATUS_BADGE.warning}`}>
                    {c.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-300">{c.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
