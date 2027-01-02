const STATUS_BADGE = {
  passed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  not_run: 'bg-slate-700/40 text-slate-300 border-slate-600/40'
};

export default function BrowserTestResults({ browserResults }) {
  if (!browserResults) {
    return (
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-6 text-sm text-slate-400">
        No browser inspection results yet. Run a simulation with Site Checks enabled.
      </div>
    );
  }

  const { driver, summary = {}, checks = [], consoleErrors = [], failedRequests = [], mobileIssues = [], screenshots = [] } = browserResults;

  return (
    <div className="space-y-5">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Driver: {driver}</h3>
          <p className="text-xs text-slate-400">
            Playwright available: <strong>{summary.playwrightAvailable ? 'Yes' : 'No (HTTP/HTML Read-Only Fallback active)'}</strong> · Avg Latency: <strong>{summary.avgLatencyMs || 0} ms</strong>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300">Passed: {summary.passed || 0}</span>
          <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300">Warnings: {summary.warnings || 0}</span>
          <span className="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-300">Failed: {summary.failed || 0}</span>
          <span className="px-2.5 py-1 rounded-full bg-slate-700/40 text-slate-300">Not Run: {summary.notRun || 0}</span>
        </div>
      </div>

      <div className="bg-navy-900 border border-navy-800 rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-navy-950 text-slate-400 uppercase tracking-wider">
            <tr>
              <th className="px-4 py-3">ID</th>
              <th className="px-4 py-3">Area</th>
              <th className="px-4 py-3">Check</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-800 text-slate-200">
            {checks.map(c => (
              <tr key={c.id} className="hover:bg-navy-800/40">
                <td className="px-4 py-3 font-mono text-purple-300">{c.id}</td>
                <td className="px-4 py-3 capitalize text-slate-400">{c.area}</td>
                <td className="px-4 py-3 font-semibold">{c.title}</td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border uppercase ${STATUS_BADGE[c.status] || STATUS_BADGE.not_run}`}>
                    {c.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-300">{c.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <h4 className="text-xs font-bold text-slate-200 mb-2">Console Errors ({consoleErrors.length})</h4>
          {consoleErrors.length === 0 ? (
            <p className="text-xs text-slate-500">None recorded.</p>
          ) : (
            <ul className="space-y-1 text-xs text-rose-300 list-disc pl-4">
              {consoleErrors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <h4 className="text-xs font-bold text-slate-200 mb-2">Failed Requests ({failedRequests.length})</h4>
          {failedRequests.length === 0 ? (
            <p className="text-xs text-slate-500">None recorded.</p>
          ) : (
            <ul className="space-y-1 text-xs text-amber-300 list-disc pl-4">
              {failedRequests.map((r, i) => <li key={i}>{r.status || 'ERR'} — {r.url} ({r.reason})</li>)}
            </ul>
          )}
        </div>
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <h4 className="text-xs font-bold text-slate-200 mb-2">Screenshots ({screenshots.length}) &amp; Mobile</h4>
          {screenshots.length === 0 ? (
            <p className="text-xs text-slate-500">No screenshots captured (requires Playwright/Chromium).</p>
          ) : (
            <ul className="space-y-1 text-xs text-emerald-300 list-disc pl-4">
              {screenshots.map((s, i) => <li key={i}>{s.label}: {s.fileName}</li>)}
            </ul>
          )}
          {mobileIssues.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-amber-300 list-disc pl-4">
              {mobileIssues.map((m, i) => <li key={i}>{m}</li>)}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
