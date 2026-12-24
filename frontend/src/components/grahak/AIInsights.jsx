export default function AIInsights({ scores, openRouterStats }) {
  const objections = scores?.commonObjections || [];
  const recommendations = scores?.improvementOpportunities || [];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white">Most Frequent Simulated Objections</h3>
          {objections.length === 0 ? (
            <p className="text-xs text-slate-400">No objections aggregated yet.</p>
          ) : (
            <ul className="space-y-2.5">
              {objections.map((o, idx) => (
                <li key={idx} className="bg-navy-950 border border-navy-800 rounded-xl p-3 text-xs">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-purple-300 font-semibold">{o.count} personas ({o.percentage}%)</span>
                  </div>
                  <p className="text-slate-200">{o.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-white">Prioritized Improvement Opportunities</h3>
          {recommendations.length === 0 ? (
            <p className="text-xs text-slate-400">No improvement recommendations generated yet.</p>
          ) : (
            <ul className="space-y-2.5">
              {recommendations.map((r, idx) => (
                <li key={idx} className="bg-navy-950 border border-navy-800 rounded-xl p-3 text-xs flex items-start gap-2.5">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase flex-shrink-0 ${
                    r.priority === 'high' ? 'bg-rose-500/20 text-rose-300' :
                    r.priority === 'medium' ? 'bg-amber-500/20 text-amber-300' :
                    'bg-slate-700 text-slate-300'
                  }`}>
                    {r.priority}
                  </span>
                  <span className="text-slate-200">{r.text} <span className="text-slate-500">({r.count})</span></span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {openRouterStats && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4 text-xs text-slate-300 flex flex-wrap gap-4">
          <span>OpenRouter Requests: <strong className="text-white">{openRouterStats.requestsSent || 0}</strong></span>
          <span>Cache Hits: <strong className="text-emerald-300">{openRouterStats.cacheHits || 0}</strong></span>
          <span>Fallbacks Used: <strong className="text-purple-300">{openRouterStats.fallbacksUsed || 0}</strong></span>
          <span>Total Tokens: <strong className="text-white">{openRouterStats.totalTokens || 0}</strong></span>
          <span>Errors: <strong className="text-rose-300">{openRouterStats.errorsCount || 0}</strong></span>
        </div>
      )}
    </div>
  );
}
