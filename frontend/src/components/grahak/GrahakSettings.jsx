export default function GrahakSettings({ settings }) {
  if (!settings) {
    return (
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 text-sm text-slate-400">
        Loading GRAHAK AI configuration...
      </div>
    );
  }

  const { safety = {}, aiProvider = {}, browserCapabilities = {}, analytics = {}, scoring = {}, segments = [] } = settings;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2 text-xs">
        <h3 className="text-sm font-bold text-emerald-300">Production Safety Guard</h3>
        <div className="flex justify-between text-slate-300"><span>Read-Only Mode</span><strong className="text-emerald-300">{safety.readOnly ? 'ENFORCED' : 'OFF'}</strong></div>
        <div className="flex justify-between text-slate-300"><span>Simulation Limit</span><strong className="text-white">{safety.simulationLimit} personas</strong></div>
        <div className="flex justify-between text-slate-300"><span>Max Concurrency</span><strong className="text-white">{safety.maxConcurrency} workers</strong></div>
        <div className="flex justify-between text-slate-300"><span>Request Timeout</span><strong className="text-white">{safety.requestTimeoutMs} ms</strong></div>
        <div className="pt-2 border-t border-navy-800 text-slate-400">
          Allowed Hosts: {(safety.allowedHosts || []).join(', ')}
        </div>
      </div>

      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2 text-xs">
        <h3 className="text-sm font-bold text-purple-300">OpenRouter &amp; Browser Drivers</h3>
        <div className="flex justify-between text-slate-300"><span>Provider</span><strong className="text-white">{aiProvider.provider}</strong></div>
        <div className="flex justify-between text-slate-300"><span>Model</span><strong className="text-white">{aiProvider.model}</strong></div>
        <div className="flex justify-between text-slate-300"><span>API Key Configured</span><strong className={aiProvider.apiKeyPresent ? 'text-emerald-300' : 'text-amber-300'}>{aiProvider.apiKeyPresent ? 'Yes (hidden)' : 'No (offline fallback)'}</strong></div>
        <div className="flex justify-between text-slate-300"><span>Browser Driver</span><strong className="text-white">{browserCapabilities.driver}</strong></div>
        <p className="pt-2 border-t border-navy-800 text-slate-400">{browserCapabilities.note}</p>
      </div>

      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2 text-xs">
        <h3 className="text-sm font-bold text-sky-300">Optional Microsoft Clarity Analytics</h3>
        <div className="flex justify-between text-slate-300"><span>Configured</span><strong className={analytics.configured ? 'text-emerald-300' : 'text-slate-400'}>{analytics.configured ? 'Yes' : 'Optional (Not Set)'}</strong></div>
        <div className="flex justify-between text-slate-300"><span>Data Sent to OpenRouter</span><strong className="text-emerald-300">Never</strong></div>
        <div className="flex justify-between text-slate-300"><span>PII Masking Required</span><strong className="text-emerald-300">Yes</strong></div>
        <p className="pt-2 border-t border-navy-800 text-slate-400">{analytics.note}</p>
      </div>

      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 space-y-2 text-xs">
        <h3 className="text-sm font-bold text-white">Scoring Weights &amp; Segments</h3>
        <div className="grid grid-cols-2 gap-1.5 text-slate-300">
          {Object.entries(scoring.defaultWeights || {}).map(([k, v]) => (
            <div key={k} className="flex justify-between bg-navy-950 rounded-lg px-2.5 py-1.5">
              <span>{scoring.weightLabels?.[k] || k}</span>
              <strong className="text-emerald-300">{Math.round(v * 100)}%</strong>
            </div>
          ))}
        </div>
        <div className="pt-2 border-t border-navy-800 flex flex-wrap gap-1.5">
          {segments.map(s => (
            <span key={s.key} className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-200 border border-purple-500/30">
              {s.code}: {s.label} ({s.count}) → {s.mappedCustomerType}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
