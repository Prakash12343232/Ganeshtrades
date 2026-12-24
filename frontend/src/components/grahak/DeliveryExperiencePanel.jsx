export default function DeliveryExperiencePanel({ catalogSnapshot, results = [] }) {
  const settings = catalogSnapshot?.settings || {};
  const inRadius = results.filter(r => r.withinDefaultRadius);
  const outRadius = results.filter(r => !r.withinDefaultRadius);
  const avgIn = inRadius.length > 0 ? Math.round(inRadius.reduce((a, b) => a + (b.deliveryConfidence || 0), 0) / inRadius.length) : 0;
  const avgOut = outRadius.length > 0 ? Math.round(outRadius.reduce((a, b) => a + (b.deliveryConfidence || 0), 0) / outRadius.length) : 0;
  const radiusCheck = (catalogSnapshot?.checks || []).find(c => c.id === 'BR-006');

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Default Delivery Radius</div>
          <div className="text-2xl font-extrabold text-emerald-300 mt-1">{settings.deliveryRadiusKm ?? 15} km</div>
          <div className="text-[11px] text-slate-500 mt-1">Origin: Pune HW4C+XJ</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Free Delivery Threshold</div>
          <div className="text-2xl font-extrabold text-white mt-1">{settings.freeDeliveryWithinKm ?? 5} km</div>
          <div className="text-[11px] text-slate-500 mt-1">Configured fee/km: ₹{settings.deliveryFeePerKm ?? 0}</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">In-Radius Confidence (Sim.)</div>
          <div className="text-2xl font-extrabold text-emerald-300 mt-1">{inRadius.length ? `${avgIn}` : '—'}</div>
          <div className="text-[11px] text-slate-500 mt-1">{inRadius.length} personas inside radius</div>
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="text-xs text-slate-400">Out-of-Radius Confidence (Sim.)</div>
          <div className="text-2xl font-extrabold text-rose-300 mt-1">{outRadius.length ? `${avgOut}` : '—'}</div>
          <div className="text-[11px] text-slate-500 mt-1">{outRadius.length} personas outside radius</div>
        </div>
      </div>

      {radiusCheck && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 text-xs text-slate-300 space-y-1">
          <h4 className="text-sm font-bold text-white">{radiusCheck.title}</h4>
          <p>{radiusCheck.note}</p>
          <p className="text-slate-400">
            Sample Haversine checks — Kharadi: <strong className="text-emerald-300">{radiusCheck.actual?.kharadiDistanceKm} km</strong> · Hinjewadi: <strong className="text-rose-300">{radiusCheck.actual?.hinjewadiDistanceKm} km</strong>
          </p>
        </div>
      )}
    </div>
  );
}
