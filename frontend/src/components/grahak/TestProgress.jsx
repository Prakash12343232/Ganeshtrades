import { FiPlay, FiPause, FiXCircle, FiShield, FiRefreshCw } from 'react-icons/fi';

const STATUS_STYLES = {
  queued: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  running: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  paused: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  completed: 'bg-mint-500/15 text-mint-300 border-mint-500/30',
  cancelled: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30'
};

export default function TestProgress({
  activeRun,
  starting,
  acting,
  mode,
  setMode,
  seed,
  setSeed,
  includeBrowserChecks,
  setIncludeBrowserChecks,
  onStart,
  onPause,
  onResume,
  onCancel,
  onRefresh
}) {
  const isActive = Boolean(activeRun && ['queued', 'running', 'paused'].includes(activeRun.status));
  const pct = activeRun?.progress?.percentage ?? 0;
  const completed = activeRun?.progress?.completed ?? 0;
  const total = activeRun?.progress?.total ?? 100;

  return (
    <div className="bg-navy-900/90 border border-navy-800 rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              <FiShield className="w-3.5 h-3.5" /> STRICT READ-ONLY
            </span>
            {activeRun && (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border uppercase ${STATUS_STYLES[activeRun.status] || STATUS_STYLES.queued}`}>
                {activeRun.status}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Simulations never create real orders, payments, customer accounts, or Khata/inventory mutations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isActive && (
            <>
              <select
                aria-label="Simulation mode"
                value={mode}
                onChange={e => setMode(e.target.value)}
                className="bg-navy-950 border border-navy-700 text-slate-200 text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-purple-400"
              >
                <option value="auto">Auto (OpenRouter + Fallback)</option>
                <option value="offline">Offline Deterministic Only</option>
                <option value="ai">Force OpenRouter AI</option>
              </select>
              <input
                aria-label="Simulation seed"
                type="text"
                value={seed}
                onChange={e => setSeed(e.target.value)}
                placeholder="Seed"
                className="bg-navy-950 border border-navy-700 text-slate-200 text-xs rounded-xl px-3 py-2 w-40 focus:outline-none focus:border-purple-400"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 px-2">
                <input
                  type="checkbox"
                  checked={includeBrowserChecks}
                  onChange={e => setIncludeBrowserChecks(e.target.checked)}
                  className="accent-emerald-500 rounded"
                />
                Site Checks
              </label>
              <button
                type="button"
                disabled={starting}
                onClick={onStart}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-500 to-purple-500 text-white hover:opacity-90 disabled:opacity-50 transition shadow-lg shadow-emerald-500/15"
              >
                <FiPlay className="w-3.5 h-3.5" />
                {starting ? 'Starting...' : 'Run 100 AI Customers'}
              </button>
            </>
          )}

          {isActive && activeRun.status !== 'paused' && (
            <button
              type="button"
              disabled={acting}
              onClick={() => onPause(activeRun.runId)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:bg-amber-500/30 disabled:opacity-50"
            >
              <FiPause className="w-3.5 h-3.5" /> Pause
            </button>
          )}
          {isActive && activeRun.status === 'paused' && (
            <button
              type="button"
              disabled={acting}
              onClick={() => onResume(activeRun.runId)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30 disabled:opacity-50"
            >
              <FiPlay className="w-3.5 h-3.5" /> Resume
            </button>
          )}
          {isActive && (
            <button
              type="button"
              disabled={acting}
              onClick={() => onCancel(activeRun.runId)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/30 hover:bg-rose-500/30 disabled:opacity-50"
            >
              <FiXCircle className="w-3.5 h-3.5" /> Cancel
            </button>
          )}

          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-navy-800 text-slate-300 hover:text-white border border-navy-700"
            aria-label="Refresh GRAHAK data"
          >
            <FiRefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {isActive && (
        <div className="space-y-1.5 pt-2 border-t border-navy-800">
          <div className="flex items-center justify-between text-xs text-slate-300">
            <span>
              Run <strong className="text-white">{activeRun.runId}</strong> · Stage:{' '}
              <span className="text-purple-300">{activeRun.stage}</span>
            </span>
            <span className="font-semibold text-emerald-300">
              {completed} / {total} ({pct}%)
            </span>
          </div>
          <div className="w-full h-2.5 bg-navy-950 rounded-full overflow-hidden border border-navy-800">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-purple-500 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
