export default function ScoreDashboard({ scores, comparison }) {
  const overall = scores?.overall;
  if (!overall) {
    return (
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 text-sm text-slate-400">
        Run a simulation to compute weighted UX scores.
      </div>
    );
  }

  const metricRows = [
    { key: 'overallUxScore', label: 'Overall UX Score', accent: 'text-emerald-300' },
    { key: 'productDiscoveryScore', label: 'Product Discovery', accent: 'text-white' },
    { key: 'pricingClarityScore', label: 'Pricing Clarity', accent: 'text-white' },
    { key: 'mobileExperienceScore', label: 'Mobile Experience', accent: 'text-white' },
    { key: 'navigationScore', label: 'Navigation', accent: 'text-white' },
    { key: 'deliveryInfoScore', label: 'Delivery Information', accent: 'text-white' },
    { key: 'checkoutUsabilityScore', label: 'Checkout Usability', accent: 'text-white' },
    { key: 'customerConfidenceScore', label: 'Customer Confidence', accent: 'text-white' },
    { key: 'simulatedPurchaseIntention', label: 'Simulated Purchase Intention (Est.)', accent: 'text-purple-300' }
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {metricRows.map(m => {
          const val = overall[m.key] ?? 0;
          const delta = comparison?.deltas?.[m.key]?.delta;
          return (
            <div key={m.key} className="bg-navy-950 border border-navy-800 rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">{m.label}</span>
                {typeof delta === 'number' && (
                  <span className={delta > 0 ? 'text-emerald-300 font-semibold' : delta < 0 ? 'text-rose-300 font-semibold' : 'text-slate-500'}>
                    {delta > 0 ? `+${delta}` : delta}
                  </span>
                )}
              </div>
              <div className={`text-2xl font-extrabold ${m.accent}`}>{val}{m.key === 'simulatedPurchaseIntention' ? '%' : ''}</div>
              <div className="w-full h-1.5 bg-navy-800 rounded-full overflow-hidden">
                <div className="h-full bg-gradient-to-r from-emerald-500 to-purple-500" style={{ width: `${Math.min(100, val)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-slate-400">{scores.formulaDocumentation}</p>
    </div>
  );
}
