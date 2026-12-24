const STEP_STYLES = {
  completed: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300',
  friction: 'bg-amber-500/15 border-amber-500/30 text-amber-300',
  dropped: 'bg-rose-500/15 border-rose-500/30 text-rose-300',
  skipped: 'bg-slate-800/50 border-navy-800 text-slate-500'
};

export default function CustomerJourney({ selectedResult, results = [] }) {
  const active = selectedResult || results[0];

  // Aggregate average score per step across all simulated personas
  const stepAgg = [];
  if (results.length > 0 && results[0]?.journey?.length) {
    for (let i = 0; i < results[0].journey.length; i += 1) {
      const def = results[0].journey[i];
      const scores = results.map(r => r.journey?.[i]?.score).filter(Number.isFinite);
      const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
      const drops = results.filter(r => r.journey?.[i]?.status === 'dropped').length;
      stepAgg.push({ step: def.step, label: def.label, avgScore, drops });
    }
  }

  return (
    <div className="space-y-5">
      {stepAgg.length > 0 && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold text-white mb-4">10-Step Average Customer Journey (Simulated)</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
            {stepAgg.map(s => (
              <div key={s.step} className="bg-navy-950 border border-navy-800 rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-purple-300 font-mono">Step {s.step}</span>
                  <span className={s.drops > 0 ? 'text-rose-300 font-semibold' : 'text-slate-500'}>
                    {s.drops > 0 ? `${s.drops} drop` : '0 drop'}
                  </span>
                </div>
                <p className="text-xs font-semibold text-white">{s.label}</p>
                <div className="w-full h-1.5 bg-navy-800 rounded-full overflow-hidden">
                  <div className="h-full bg-gradient-to-r from-emerald-500 to-purple-500" style={{ width: `${s.avgScore}%` }} />
                </div>
                <div className="text-[11px] text-emerald-300 font-bold">{s.avgScore} / 100</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {active ? (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-4">
          <div>
            <h4 className="text-sm font-bold text-white">
              Selected Journey: {active.customerId} — {active.name} ({active.segmentLabel})
            </h4>
            <p className="text-xs text-slate-400">{active.feedback}</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {(active.journey || []).map(step => (
              <div key={step.step} className={`border rounded-xl p-3 text-xs ${STEP_STYLES[step.status] || STEP_STYLES.skipped}`}>
                <div className="flex justify-between font-mono text-[10px] mb-1">
                  <span>#{step.step}</span>
                  <span className="uppercase">{step.status}</span>
                </div>
                <div className="font-semibold text-white">{step.label}</div>
                <div className="mt-1 font-bold">{step.score} / 100</div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 text-sm text-slate-400">
          Run a simulation to inspect customer journey steps.
        </div>
      )}
    </div>
  );
}
