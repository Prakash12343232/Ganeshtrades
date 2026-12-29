import { useState, useEffect, useCallback, useMemo } from 'react';
import toast from 'react-hot-toast';
import { FiSearch, FiCpu, FiX } from 'react-icons/fi';
import {
  getGrahakStatus,
  getGrahakSettings,
  getGrahakRuns,
  getGrahakRun,
  getGrahakPersonas,
  startGrahakRun,
  pauseGrahakRun,
  resumeGrahakRun,
  cancelGrahakRun,
  exportGrahakReport
} from '../../services/api';
import TestProgress from '../../components/grahak/TestProgress';
import GrahakOverview from '../../components/grahak/GrahakOverview';
import CustomerSegments from '../../components/grahak/CustomerSegments';
import CustomerPersonaCard from '../../components/grahak/CustomerPersonaCard';
import BrowserTestResults from '../../components/grahak/BrowserTestResults';
import CustomerJourney from '../../components/grahak/CustomerJourney';
import ProductDiscoveryPanel from '../../components/grahak/ProductDiscoveryPanel';
import PricingAnalysisPanel from '../../components/grahak/PricingAnalysisPanel';
import DeliveryExperiencePanel from '../../components/grahak/DeliveryExperiencePanel';
import AIInsights from '../../components/grahak/AIInsights';
import FailedTestsPanel from '../../components/grahak/FailedTestsPanel';
import ReportExport from '../../components/grahak/ReportExport';
import GrahakSettings from '../../components/grahak/GrahakSettings';
import { DashboardSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'customers', label: '100 AI Customers' },
  { id: 'segments', label: 'Customer Segments' },
  { id: 'browser', label: 'Browser Tests' },
  { id: 'journeys', label: 'Customer Journeys' },
  { id: 'discovery', label: 'Product Discovery' },
  { id: 'pricing', label: 'Pricing Analysis' },
  { id: 'delivery', label: 'Delivery Experience' },
  { id: 'insights', label: 'AI Insights' },
  { id: 'failed', label: 'Failed Tests' },
  { id: 'reports', label: 'Reports' },
  { id: 'settings', label: 'Settings' }
];

const SEGMENT_FILTERS = [
  { value: '', label: 'All Segments' },
  { value: 'retail', label: 'Retail (20)' },
  { value: 'hotel', label: 'Hotels (20)' },
  { value: 'pg', label: 'PG / Hostel (20)' },
  { value: 'family', label: 'Families (20)' },
  { value: 'wholesale', label: 'Wholesale (20)' }
];

export default function AdminGrahak() {
  const [activeTab, setActiveTab] = useState('overview');
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [compareRunId, setCompareRunId] = useState('');
  const [personasData, setPersonasData] = useState({ personas: [], segmentSummary: [] });
  const [segmentFilter, setSegmentFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPersonaModal, setSelectedPersonaModal] = useState(null);
  const [selectedJourneyResult, setSelectedJourneyResult] = useState(null);
  const [mode, setMode] = useState('auto');
  const [seed, setSeed] = useState('ganesh-trades-2026');
  const [includeBrowserChecks, setIncludeBrowserChecks] = useState(true);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [acting, setActing] = useState(false);

  const loadRunDetail = useCallback(async (runId, compareTo = '') => {
    if (!runId) {
      setSelectedRun(null);
      return;
    }
    try {
      const res = await getGrahakRun(runId, compareTo ? { compareTo } : undefined);
      setSelectedRun(res.data.data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load run details');
    }
  }, []);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [statusRes, settingsRes, runsRes, personasRes] = await Promise.all([
        getGrahakStatus(),
        getGrahakSettings(),
        getGrahakRuns({ limit: 20 }),
        getGrahakPersonas()
      ]);
      const statusData = statusRes.data.data;
      const runsList = runsRes.data.data || [];
      setStatus(statusData);
      setSettings(settingsRes.data.data);
      setRuns(runsList);
      setPersonasData(personasRes.data.data || { personas: [], segmentSummary: [] });

      const targetId = statusData?.activeRun?.runId || statusData?.lastCompletedRun?.runId || runsList[0]?.runId;
      if (targetId && !selectedRun) {
        await loadRunDetail(targetId, compareRunId);
      }
    } catch (err) {
      if (!silent) toast.error(err.response?.data?.message || 'Failed to load GRAHAK AI dashboard');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [loadRunDetail, selectedRun, compareRunId]);

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedRun?.runId && compareRunId) {
      loadRunDetail(selectedRun.runId, compareRunId);
    }
  }, [compareRunId, selectedRun?.runId, loadRunDetail]);

  // Poll while a simulation is actively running or queued
  useEffect(() => {
    const active = status?.activeRun;
    if (!active || !['queued', 'running'].includes(active.status)) return undefined;
    const timer = setInterval(async () => {
      try {
        const sRes = await getGrahakStatus();
        const nextStatus = sRes.data.data;
        setStatus(nextStatus);
        if (!nextStatus.activeRun) {
          const rRes = await getGrahakRuns({ limit: 20 });
          setRuns(rRes.data.data || []);
          const lastId = nextStatus.lastCompletedRun?.runId || active.runId;
          if (lastId) await loadRunDetail(lastId, compareRunId);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [status?.activeRun, loadRunDetail, compareRunId]);

  const resultsById = useMemo(() => {
    const map = new Map();
    for (const r of (selectedRun?.results || [])) {
      map.set(r.customerId, r);
    }
    return map;
  }, [selectedRun?.results]);

  const displayedPersonas = useMemo(() => {
    const source = selectedRun?.personas?.length ? selectedRun.personas : (personasData.personas || []);
    const q = searchQuery.trim().toLowerCase();
    return source.filter(p => {
      if (segmentFilter && p.segment !== segmentFilter) return false;
      if (q && !(
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.customerId || '').toLowerCase().includes(q) ||
        String(p.locality || '').toLowerCase().includes(q) ||
        String(p.shoppingObjective || '').toLowerCase().includes(q)
      )) {
        return false;
      }
      return true;
    });
  }, [selectedRun?.personas, personasData.personas, segmentFilter, searchQuery]);

  const handleStart = async () => {
    setStarting(true);
    try {
      const res = await startGrahakRun({
        seed: seed.trim() || 'ganesh-trades-2026',
        mode,
        personaLimit: 100,
        includeBrowserChecks
      });
      toast.success(`Simulation ${res.data.data.runId} queued (read-only)`);
      await loadAll(true);
      await loadRunDetail(res.data.data.runId, '');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to start simulation');
    } finally {
      setStarting(false);
    }
  };

  const handlePause = async (runId) => {
    setActing(true);
    try {
      await pauseGrahakRun(runId);
      toast.success('Simulation paused');
      await loadAll(true);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to pause simulation');
    } finally {
      setActing(false);
    }
  };

  const handleResume = async (runId) => {
    setActing(true);
    try {
      await resumeGrahakRun(runId);
      toast.success('Simulation resumed');
      await loadAll(true);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to resume simulation');
    } finally {
      setActing(false);
    }
  };

  const handleCancel = async (runId) => {
    setActing(true);
    try {
      await cancelGrahakRun(runId);
      toast.success('Simulation cancelled');
      await loadAll(true);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to cancel simulation');
    } finally {
      setActing(false);
    }
  };

  const triggerDownload = (blob, filename) => {
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  const handleExportJson = async (runId) => {
    try {
      const res = await exportGrahakReport(runId, 'json');
      triggerDownload(new Blob([JSON.stringify(res.data.data, null, 2)], { type: 'application/json' }), `${runId}-report.json`);
      toast.success('JSON report exported');
    } catch {
      toast.error('Failed to export JSON report');
    }
  };

  const handleExportHtml = async (runId) => {
    try {
      const res = await exportGrahakReport(runId, 'html');
      triggerDownload(new Blob([res.data], { type: 'text/html' }), `${runId}-report.html`);
      toast.success('HTML report exported');
    } catch {
      toast.error('Failed to export HTML report');
    }
  };

  return (
    <div className="space-y-5 text-slate-100">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-purple-500/30 border border-purple-500/30 flex items-center justify-center">
            <FiCpu className="w-6 h-6 text-emerald-300" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
              GRAHAK AI
            </h1>
            <p className="text-xs text-slate-400">
              100 AI Customers Test Your Website · Read-Only QA &amp; UX Simulation System
            </p>
          </div>
        </div>
      </div>

      {/* Control Bar */}
      <TestProgress
        activeRun={status?.activeRun}
        starting={starting}
        acting={acting}
        mode={mode}
        setMode={setMode}
        seed={seed}
        setSeed={setSeed}
        includeBrowserChecks={includeBrowserChecks}
        setIncludeBrowserChecks={setIncludeBrowserChecks}
        onStart={handleStart}
        onPause={handlePause}
        onResume={handleResume}
        onCancel={handleCancel}
        onRefresh={() => loadAll(false)}
      />

      {/* Section Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-hide">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition border ${
              activeTab === tab.id
                ? 'bg-gradient-to-r from-emerald-500/20 to-purple-500/25 text-white border-purple-400/50'
                : 'bg-navy-900 text-slate-400 border-navy-800 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <DashboardSkeleton />
      ) : (
        <>
          {activeTab === 'overview' && <GrahakOverview status={status} selectedRun={selectedRun} />}

          {activeTab === 'customers' && (
            <div className="space-y-4">
              <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative flex-1">
                  <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 w-4 h-4" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search by ID, name, locality, or objective..."
                    className="w-full bg-navy-950 border border-navy-700 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-purple-400"
                  />
                </div>
                <select
                  aria-label="Filter by segment"
                  value={segmentFilter}
                  onChange={e => setSegmentFilter(e.target.value)}
                  className="bg-navy-950 border border-navy-700 rounded-xl px-3 py-2 text-xs text-slate-200"
                >
                  {SEGMENT_FILTERS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <span className="text-xs text-slate-400 self-center whitespace-nowrap tabular-nums">
                  Showing {displayedPersonas.length}
                </span>
              </div>
              {displayedPersonas.length === 0 ? (
                <EmptyState
                  compact
                  icon={<FiSearch />}
                  title="No matching AI personas"
                  description="Clear the search query or select All Segments to browse all 100 synthetic buyers."
                  action={(searchQuery || segmentFilter) ? {
                    label: 'Reset Filters',
                    onClick: () => { setSearchQuery(''); setSegmentFilter(''); }
                  } : undefined}
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {displayedPersonas.map(persona => (
                    <CustomerPersonaCard
                      key={persona.customerId}
                      persona={persona}
                      result={resultsById.get(persona.customerId)}
                      onSelect={(p, r) => setSelectedPersonaModal({ persona: p, result: r })}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'segments' && (
            <CustomerSegments
              segmentScores={selectedRun?.scores?.segmentScores || []}
              segmentSummary={selectedRun?.segmentSummary || personasData.segmentSummary || []}
            />
          )}

          {activeTab === 'browser' && <BrowserTestResults browserResults={selectedRun?.browserResults} />}

          {activeTab === 'journeys' && (
            <CustomerJourney
              selectedResult={selectedJourneyResult}
              results={selectedRun?.results || []}
            />
          )}

          {activeTab === 'discovery' && (
            <ProductDiscoveryPanel
              catalogSnapshot={selectedRun?.catalogSnapshot}
              results={selectedRun?.results || []}
            />
          )}

          {activeTab === 'pricing' && (
            <PricingAnalysisPanel catalogSnapshot={selectedRun?.catalogSnapshot} />
          )}

          {activeTab === 'delivery' && (
            <DeliveryExperiencePanel
              catalogSnapshot={selectedRun?.catalogSnapshot}
              results={selectedRun?.results || []}
            />
          )}

          {activeTab === 'insights' && (
            <AIInsights
              scores={selectedRun?.scores}
              openRouterStats={selectedRun?.openRouterStats}
            />
          )}

          {activeTab === 'failed' && (
            <FailedTestsPanel
              scores={selectedRun?.scores}
              browserResults={selectedRun?.browserResults}
              results={selectedRun?.results || []}
            />
          )}

          {activeTab === 'reports' && (
            <ReportExport
              runs={runs}
              selectedRun={selectedRun}
              compareRunId={compareRunId}
              setCompareRunId={setCompareRunId}
              onSelectRun={id => loadRunDetail(id, compareRunId)}
              onExportJson={handleExportJson}
              onExportHtml={handleExportHtml}
            />
          )}

          {activeTab === 'settings' && <GrahakSettings settings={settings} />}
        </>
      )}

      {/* Persona Detail Modal */}
      {selectedPersonaModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-navy-900 border border-navy-700 rounded-2xl max-w-xl w-full p-5 space-y-3 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-xs font-mono text-purple-300">{selectedPersonaModal.persona.customerId}</span>
                <h3 className="text-lg font-bold text-white">{selectedPersonaModal.persona.name}</h3>
                <p className="text-xs text-slate-400">
                  {selectedPersonaModal.persona.segmentLabel} · {selectedPersonaModal.persona.locality} ({selectedPersonaModal.persona.distanceFromShopKm} km) · {selectedPersonaModal.persona.deviceType}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close persona detail"
                onClick={() => setSelectedPersonaModal(null)}
                className="p-1.5 rounded-lg bg-navy-800 text-slate-300 hover:text-white"
              >
                <FiX />
              </button>
            </div>
            <div className="text-xs text-slate-300 space-y-1.5 bg-navy-950 p-3 rounded-xl border border-navy-800">
              <p><strong>Objective:</strong> {selectedPersonaModal.persona.shoppingObjective}</p>
              <p><strong>Budget:</strong> ₹{Number(selectedPersonaModal.persona.budget || 0).toLocaleString('en-IN')}</p>
              <p><strong>Preferred Products:</strong> {(selectedPersonaModal.persona.preferredProducts || []).join(', ')}</p>
              <p><strong>Quantity Prefs:</strong> {(selectedPersonaModal.persona.quantityPreferences || []).join(', ')}</p>
              <p><strong>Delivery Expectation:</strong> {selectedPersonaModal.persona.deliveryExpectations}</p>
              <p><strong>Motivation:</strong> {selectedPersonaModal.persona.purchaseMotivation}</p>
            </div>
            {selectedPersonaModal.result && (
              <div className="space-y-2 text-xs">
                <p className="text-emerald-300 font-semibold">{selectedPersonaModal.result.feedback}</p>
                {selectedPersonaModal.result.objections?.length > 0 && (
                  <div>
                    <strong className="text-amber-300">Objections:</strong>
                    <ul className="list-disc pl-5 text-slate-300 mt-1">
                      {selectedPersonaModal.result.objections.map((o, i) => <li key={i}>{o}</li>)}
                    </ul>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedJourneyResult(selectedPersonaModal.result);
                    setSelectedPersonaModal(null);
                    setActiveTab('journeys');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-purple-500/20 text-purple-200 border border-purple-500/30 font-semibold"
                >
                  Inspect 10-Step Journey
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
