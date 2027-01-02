import { FiDownload, FiFileText } from 'react-icons/fi';
import ScoreDashboard from './ScoreDashboard';

export default function ReportExport({
  runs = [],
  selectedRun,
  compareRunId,
  setCompareRunId,
  onSelectRun,
  onExportJson,
  onExportHtml
}) {
  return (
    <div className="space-y-5">
      <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-white">Reports &amp; Run Comparison</h3>
          <p className="text-xs text-slate-400">
            Export sanitized HTML or structured JSON reports for any completed simulation run.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select run to inspect"
            value={selectedRun?.runId || ''}
            onChange={e => onSelectRun(e.target.value)}
            className="bg-navy-950 border border-navy-700 text-slate-200 text-xs rounded-xl px-3 py-2"
          >
            <option value="">Select run...</option>
            {runs.map(r => (
              <option key={r.runId} value={r.runId}>
                {r.runId} ({r.status})
              </option>
            ))}
          </select>

          <select
            aria-label="Compare against previous run"
            value={compareRunId}
            onChange={e => setCompareRunId(e.target.value)}
            className="bg-navy-950 border border-navy-700 text-slate-200 text-xs rounded-xl px-3 py-2"
          >
            <option value="">Compare with...</option>
            {runs.filter(r => r.runId !== selectedRun?.runId && r.status === 'completed').map(r => (
              <option key={r.runId} value={r.runId}>
                {r.runId}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={!selectedRun}
            onClick={() => onExportJson(selectedRun.runId)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30 disabled:opacity-40"
          >
            <FiDownload className="w-3.5 h-3.5" /> Export JSON
          </button>

          <button
            type="button"
            disabled={!selectedRun}
            onClick={() => onExportHtml(selectedRun.runId)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-purple-500/20 text-purple-300 border border-purple-500/30 hover:bg-purple-500/30 disabled:opacity-40"
          >
            <FiFileText className="w-3.5 h-3.5" /> Export HTML
          </button>
        </div>
      </div>

      {selectedRun && (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5">
          <ScoreDashboard scores={selectedRun.scores} comparison={selectedRun.comparison} />
        </div>
      )}

      <div className="bg-navy-900 border border-navy-800 rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-navy-950 text-slate-400 uppercase tracking-wider">
            <tr>
              <th className="px-4 py-3">Run ID</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Mode</th>
              <th className="px-4 py-3">Seed</th>
              <th className="px-4 py-3">UX Score</th>
              <th className="px-4 py-3">Sim. Intent</th>
              <th className="px-4 py-3">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-800 text-slate-200">
            {runs.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">No simulation runs recorded yet.</td></tr>
            ) : runs.map(r => (
              <tr
                key={r.runId}
                onClick={() => onSelectRun(r.runId)}
                className={`cursor-pointer hover:bg-navy-800/60 ${selectedRun?.runId === r.runId ? 'bg-purple-500/10' : ''}`}
              >
                <td className="px-4 py-3 font-mono text-emerald-300">{r.runId}</td>
                <td className="px-4 py-3 uppercase font-semibold">{r.status}</td>
                <td className="px-4 py-3">{r.mode}</td>
                <td className="px-4 py-3 font-mono text-slate-400">{r.seed}</td>
                <td className="px-4 py-3 font-bold">{r.overallScores?.overallUxScore ?? '—'}</td>
                <td className="px-4 py-3 text-purple-300">{r.overallScores?.simulatedPurchaseIntention != null ? `${r.overallScores.simulatedPurchaseIntention}%` : '—'}</td>
                <td className="px-4 py-3 text-slate-400">{r.createdAt ? new Date(r.createdAt).toLocaleString('en-IN') : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
