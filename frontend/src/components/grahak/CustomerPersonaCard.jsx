const DECISION_BADGE = {
  would_purchase: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  hesitant: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  would_abandon: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  pending: 'bg-slate-700/40 text-slate-300 border-slate-600/40'
};

export default function CustomerPersonaCard({ persona, result, onSelect }) {
  const decision = result?.decision || persona?.purchaseDecision || 'pending';

  return (
    <button
      type="button"
      onClick={() => onSelect?.(persona, result)}
      className="text-left bg-navy-900 hover:bg-navy-800/80 border border-navy-800 hover:border-purple-500/40 rounded-2xl p-4 transition space-y-2.5 w-full"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="text-[11px] font-mono text-purple-300">{persona.customerId}</span>
          <h4 className="text-sm font-bold text-white leading-tight">{persona.name}</h4>
          <p className="text-[11px] text-slate-400">
            {persona.segmentLabel} · {persona.ageGroup} · {persona.locality}
          </p>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap ${DECISION_BADGE[decision] || DECISION_BADGE.pending}`}>
          {decision.replace('_', ' ')}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-[11px] bg-navy-950/70 rounded-xl p-2">
        <div>
          <span className="text-slate-500 block">Budget</span>
          <strong className="text-slate-200">₹{Number(persona.budget || 0).toLocaleString('en-IN')}</strong>
        </div>
        <div>
          <span className="text-slate-500 block">Device</span>
          <strong className="text-slate-200 capitalize">{persona.deviceType}</strong>
        </div>
        <div>
          <span className="text-slate-500 block">Radius</span>
          <strong className={persona.withinDefaultRadius ? 'text-emerald-300' : 'text-rose-300'}>
            {persona.distanceFromShopKm} km
          </strong>
        </div>
      </div>

      <p className="text-xs text-slate-300 line-clamp-2">{persona.shoppingObjective}</p>

      {result && (
        <div className="flex items-center justify-between text-[11px] pt-2 border-t border-navy-800">
          <span className="text-emerald-300">Pricing: {result.pricingClarity}</span>
          <span className="text-sky-300">Delivery: {result.deliveryConfidence}</span>
          <span className="text-purple-300">Intent*: {result.purchaseIntent}%</span>
        </div>
      )}
    </button>
  );
}
