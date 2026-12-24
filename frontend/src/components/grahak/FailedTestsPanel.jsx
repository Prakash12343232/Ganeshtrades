export default function FailedTestsPanel({ scores, browserResults, results = [] }) {
  const criticalIssues = scores?.criticalIssues || [];
  const failedBrowser = (browserResults?.checks || []).filter(c => c.status === 'failed' || c.status === 'warning');
  const abandoned = results.filter(r => r.decision === 'would_abandon');

  return (
    <div className="space-y-5">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-white">Critical / High Business &amp; Browser Issues ({criticalIssues.length})</h3>
        {criticalIssues.length === 0 ? (
          <p className="text-xs text-emerald-300">No critical or high-severity issues detected.</p>
        ) : (
          <ul className="space-y-2">
            {criticalIssues.map((issue, idx) => (
              <li key={idx} className="bg-navy-950 border border-rose-500/30 rounded-xl p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-white">{issue.id}: {issue.title}</strong>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-rose-500/20 text-rose-300">{issue.severity}</span>
                </div>
                <p className="text-slate-300 mt-1">{issue.details}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {failedBrowser.length > 0 && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2">
          <h4 className="text-sm font-bold text-white">Browser Check Failures / Warnings ({failedBrowser.length})</h4>
          <ul className="space-y-1.5 text-xs text-amber-200 list-disc pl-5">
            {failedBrowser.map(c => <li key={c.id}><strong>{c.id}</strong>: {c.title} — {c.details}</li>)}
          </ul>
        </div>
      )}

      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-3">
        <h4 className="text-sm font-bold text-white">Abandoned Simulated Scenarios ({abandoned.length})</h4>
        {abandoned.length === 0 ? (
          <p className="text-xs text-slate-400">No abandoned personas in the selected run.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
            {abandoned.slice(0, 24).map(r => (
              <div key={r.customerId} className="bg-navy-950 border border-navy-800 rounded-xl p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <strong className="text-white">{r.customerId} · {r.name}</strong>
                  <span className="text-rose-300 font-semibold">{r.segmentLabel}</span>
                </div>
                <p className="text-slate-400">{r.locality} ({r.distanceFromShopKm} km)</p>
                <p className="text-rose-200">{r.abandonmentReason}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
