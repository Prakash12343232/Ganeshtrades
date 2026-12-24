import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell
} from 'recharts';
import { FiUsers, FiActivity, FiCheckCircle, FiAlertTriangle, FiCpu } from 'react-icons/fi';

const PIE_COLORS = ['#34d399', '#a78bfa', '#f43f5e'];

export default function GrahakOverview({ status, selectedRun }) {
  const overall = selectedRun?.scores?.overall;
  const decisions = selectedRun?.scores?.decisions;
  const browserSummary = selectedRun?.browserResults?.summary;
  const aiStats = selectedRun?.openRouterStats;
  const segmentScores = selectedRun?.scores?.segmentScores || [];

  const pieData = decisions
    ? [
        { name: 'Would Purchase (Est.)', value: decisions.would_purchase || 0 },
        { name: 'Hesitant (Est.)', value: decisions.hesitant || 0 },
        { name: 'Would Abandon (Est.)', value: decisions.would_abandon || 0 }
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="bg-purple-500/10 border border-purple-500/30 rounded-xl px-4 py-3 text-xs text-purple-100">
        <strong>Simulation Notice:</strong> Scores and purchase intent are AI/deterministic simulated estimates for UX testing — they do <em>not</em> represent verified live customers or actual conversion rates. Real visitor analytics (optional Microsoft Clarity) remain strictly separate.
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Overall UX Score (Est.)</span>
            <FiActivity className="text-emerald-400" />
          </div>
          <div className="mt-2 text-3xl font-extrabold text-emerald-400">
            {overall ? overall.overallUxScore : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            Weighted across 7 UX dimensions
          </div>
        </div>

        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Simulated Personas</span>
            <FiUsers className="text-purple-400" />
          </div>
          <div className="mt-2 text-3xl font-extrabold text-white">
            {selectedRun ? (selectedRun.results?.length ?? selectedRun.progress?.completed ?? 0) : 0}
            <span className="text-base font-semibold text-slate-500"> / {selectedRun?.personaLimit ?? 100}</span>
          </div>
          <div className="mt-1 text-xs text-slate-400">
            Seed: {selectedRun?.seed || 'not yet run'}
          </div>
        </div>

        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Simulated Purchase Intent</span>
            <FiCheckCircle className="text-purple-400" />
          </div>
          <div className="mt-2 text-3xl font-extrabold text-purple-300">
            {overall ? `${overall.simulatedPurchaseIntention}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            Simulated estimate only (not live CVR)
          </div>
        </div>

        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Site / Rule Checks</span>
            <FiAlertTriangle className="text-amber-400" />
          </div>
          <div className="mt-2 text-3xl font-extrabold text-white">
            {browserSummary ? `${browserSummary.passed} Pass` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {browserSummary
              ? `${browserSummary.failed} failed · ${browserSummary.warnings} warn · ${browserSummary.notRun} not run`
              : 'Launch a run to inspect live site'}
          </div>
        </div>
      </div>

      {!selectedRun ? (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl p-8 text-center space-y-2">
          <FiCpu className="w-8 h-8 text-purple-400 mx-auto" />
          <h3 className="text-base font-bold text-white">No completed simulation run yet</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Click <strong>Run 100 AI Customers</strong> above to generate 100 seeded personas, verify real Ganesh Trades pricing/delivery rules, and inspect live public pages in strict read-only mode.
          </p>
          <p className="text-[11px] text-slate-500">
            AI Provider: {status?.aiProvider?.configured ? `OpenRouter (${status.aiProvider.model})` : 'Deterministic Offline Fallback (OPENROUTER_API_KEY not configured)'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 bg-navy-900 border border-navy-800 rounded-2xl p-5">
            <h3 className="text-sm font-bold text-white mb-4">UX Score by Customer Segment (Estimated)</h3>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={segmentScores}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="label" stroke="#94a3b8" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} stroke="#94a3b8" tick={{ fontSize: 11 }} />
                  <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 10, fontSize: 12 }} />
                  <Bar dataKey="overallUxScore" name="UX Score" fill="#34d399" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="simulatedPurchaseIntention" name="Sim. Intent %" fill="#a78bfa" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-navy-900 border border-navy-800 rounded-2xl p-5">
            <h3 className="text-sm font-bold text-white mb-4">Simulated Decisions</h3>
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={78} paddingAngle={3}>
                    {pieData.map((entry, idx) => (
                      <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 10, fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1 text-xs mt-2">
              {pieData.map((d, idx) => (
                <div key={d.name} className="flex items-center justify-between text-slate-300">
                  <span className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: PIE_COLORS[idx] }} />
                    {d.name}
                  </span>
                  <strong className="text-white">{d.value}</strong>
                </div>
              ))}
            </div>
            {aiStats && (
              <div className="mt-4 pt-3 border-t border-navy-800 text-[11px] text-slate-400">
                OpenRouter reqs: {aiStats.requestsSent || 0} · Cache hits: {aiStats.cacheHits || 0} · Fallbacks: {aiStats.fallbacksUsed || 0}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
