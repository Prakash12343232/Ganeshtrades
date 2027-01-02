import { useState, useEffect, useCallback } from 'react';
import {
  getProductRequests,
  approveProductRequest,
  rejectProductRequest,
  fulfillProductRequest
} from '../../services/api';
import toast from 'react-hot-toast';
import {
  FiCheck,
  FiX,
  FiClock,
  FiPackage,
  FiSearch,
  FiLayers,
  FiList,
  FiMessageSquare,
  FiUsers
} from 'react-icons/fi';
import { useDebounce } from '../../utils/useDebounce';
import { CardListSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

const STATUS_BADGE = {
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  approved: 'bg-mint-500/15 text-mint-300 border-mint-500/30',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  fulfilled: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
};

function WhatsAppStatusPill({ req }) {
  if (!req.whatsappConsent) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-navy-850 text-slate-400 border border-navy-700">
        No WA Consent
      </span>
    );
  }
  const st = req.notificationLog?.whatsappStatus;
  if (st === 'sent') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
        <FiMessageSquare className="w-3 h-3" /> WA Sent
      </span>
    );
  }
  if (st === 'not_configured') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/30" title="Configure WHATSAPP_ACCESS_TOKEN & WHATSAPP_PHONE_NUMBER_ID to send live WhatsApp alerts">
        WA Not Configured
      </span>
    );
  }
  if (st === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-300 border border-rose-500/30" title={req.notificationLog?.whatsappError || 'Delivery failed'}>
        WA Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-mint-500/15 text-mint-300 border border-mint-500/30">
      WA Opted-In
    </span>
  );
}

export default function AdminProductRequests() {
  const [viewMode, setViewMode] = useState('requests'); // 'requests' | 'grouped'
  const [requests, setRequests] = useState([]);
  const [groupedSummary, setGroupedSummary] = useState([]);
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0, fulfilled: 0 });
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [loading, setLoading] = useState(true);

  // Action modals
  const [approveTarget, setApproveTarget] = useState(null);
  const [approveForm, setApproveForm] = useState({
    expectedAvailabilityDate: '',
    availabilityText: '',
    adminNotes: '',
    approveGroup: true
  });
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectForm, setRejectForm] = useState({
    rejectionReason: '',
    adminNotes: '',
    rejectGroup: false
  });
  const [submitting, setSubmitting] = useState(false);

  const fetchRequests = useCallback(async (page = 1) => {
    setLoading(true);
    try {
      const params = { status: statusFilter, page, limit: 25 };
      if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
      const { data } = await getProductRequests(params);
      setRequests(data.data || []);
      setGroupedSummary(data.groupedSummary || []);
      setCounts(data.counts || { pending: 0, approved: 0, rejected: 0, fulfilled: 0 });
      setPagination(data.pagination || { total: 0, page: 1, pages: 1 });
    } catch {
      toast.error('Failed to load product requests');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, debouncedSearch]);

  useEffect(() => {
    fetchRequests(1);
  }, [fetchRequests]);

  const openApprove = (req) => {
    const twoDays = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    setApproveTarget(req);
    setApproveForm({
      expectedAvailabilityDate: twoDays,
      availabilityText: '',
      adminNotes: '',
      approveGroup: true
    });
  };

  const handleApproveSubmit = async (e) => {
    e.preventDefault();
    if (!approveTarget) return;
    if (!approveForm.expectedAvailabilityDate && !approveForm.availabilityText.trim()) {
      toast.error('Provide an expected date or availability ETA');
      return;
    }
    setSubmitting(true);
    try {
      const { data } = await approveProductRequest(approveTarget._id, {
        ...(approveForm.expectedAvailabilityDate && { expectedAvailabilityDate: approveForm.expectedAvailabilityDate }),
        availabilityText: approveForm.availabilityText.trim(),
        adminNotes: approveForm.adminNotes.trim(),
        approveGroup: approveForm.approveGroup
      });
      const waStatuses = (data.notificationResults || []).map(r => r.whatsapp?.status).filter(Boolean);
      const sentCount = waStatuses.filter(s => s === 'sent').length;
      const notConfigured = waStatuses.some(s => s === 'not_configured');
      toast.success(
        `${data.approvedCount || 1} request(s) approved.` +
        (sentCount > 0 ? ` ${sentCount} WhatsApp alert(s) sent.` : notConfigured ? ' In-app notified (WhatsApp gateway unconfigured).' : '')
      );
      setApproveTarget(null);
      fetchRequests(pagination.page);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Approval failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectSubmit = async (e) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setSubmitting(true);
    try {
      const { data } = await rejectProductRequest(rejectTarget._id, {
        rejectionReason: rejectForm.rejectionReason.trim(),
        adminNotes: rejectForm.adminNotes.trim(),
        rejectGroup: rejectForm.rejectGroup
      });
      toast.success(`${data.rejectedCount || 1} request(s) rejected`);
      setRejectTarget(null);
      fetchRequests(pagination.page);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Rejection failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFulfill = async (req) => {
    const prevRequests = requests;
    const prevCounts = counts;
    const prevStatus = req.status;
    setRequests(curr => curr.map(r => (r._id === req._id ? { ...r, status: 'fulfilled' } : r)));
    if (prevStatus && prevStatus !== 'fulfilled') {
      setCounts(curr => ({
        ...curr,
        [prevStatus]: Math.max(0, (curr[prevStatus] || 0) - 1),
        fulfilled: (curr.fulfilled || 0) + 1
      }));
    }
    try {
      await fulfillProductRequest(req._id);
      toast.success(`"${req.productName}" marked as In Stock & customer notified`);
      fetchRequests(pagination.page);
    } catch (err) {
      setRequests(prevRequests);
      setCounts(prevCounts);
      toast.error(err.response?.data?.message || 'Failed to mark fulfilled');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & KPI summary */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Customer Product Requests</h1>
          <p className="text-sm text-slate-400">Review demanded items, track grouped demand, and send ETA or availability alerts</p>
        </div>

        <div className="flex bg-navy-900 border border-navy-800 rounded-xl p-1 w-full sm:w-fit overflow-x-auto">
          <button
            type="button"
            onClick={() => setViewMode('requests')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
              viewMode === 'requests' ? 'bg-mint-500 text-navy-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FiList className="w-4 h-4" /> All Requests
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grouped')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
              viewMode === 'grouped' ? 'bg-mint-500 text-navy-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FiLayers className="w-4 h-4" /> Grouped Demand ({groupedSummary.length})
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { key: 'pending', label: 'Pending Review', val: counts.pending, cls: 'text-amber-400 border-amber-500/30' },
          { key: 'approved', label: 'Approved (ETA Sent)', val: counts.approved, cls: 'text-mint-400 border-mint-500/30' },
          { key: 'fulfilled', label: 'Fulfilled / Stocked', val: counts.fulfilled, cls: 'text-emerald-400 border-emerald-500/30' },
          { key: 'rejected', label: 'Rejected', val: counts.rejected, cls: 'text-rose-400 border-rose-500/30' }
        ].map(k => (
          <button
            key={k.key}
            type="button"
            onClick={() => { setViewMode('requests'); setStatusFilter(k.key); }}
            className={`text-left bg-navy-900 rounded-2xl border p-4 hover:bg-navy-850 transition-all ${k.cls}`}
          >
            <p className="text-xs text-slate-400">{k.label}</p>
            <p className={`text-2xl font-extrabold mt-1 tabular-nums ${k.cls.split(' ')[0]}`}>{k.val || 0}</p>
          </button>
        ))}
      </div>

      {viewMode === 'grouped' ? (
        <div className="bg-navy-900 border border-navy-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-navy-800 flex items-center justify-between flex-wrap gap-2">
            <h2 className="font-bold text-white flex items-center gap-2">
              <FiUsers className="text-mint-400" /> Duplicate-Grouped Product Demand
            </h2>
            <span className="text-xs text-slate-400">Sorted by pending demand</span>
          </div>
          {groupedSummary.length === 0 ? (
            <EmptyState
              compact
              icon={<FiLayers />}
              title="No grouped product requests yet"
              description="Duplicate item requests from multiple customers will automatically aggregate here."
              action={{ label: 'View All Requests', onClick: () => setViewMode('requests') }}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-slate-300">
                <thead>
                  <tr className="bg-navy-950 border-b border-navy-800 text-slate-400 text-xs">
                    <th className="text-left py-3 px-4 font-semibold">Requested Item</th>
                    <th className="text-left py-3 px-4 font-semibold">Brand / Pack</th>
                    <th className="text-left py-3 px-4 font-semibold">Total Requests</th>
                    <th className="text-left py-3 px-4 font-semibold">Pending</th>
                    <th className="text-left py-3 px-4 font-semibold">Total Qty</th>
                    <th className="text-left py-3 px-4 font-semibold">Unique Customers</th>
                    <th className="text-left py-3 px-4 font-semibold">Latest</th>
                  </tr>
                </thead>
                <tbody>
                  {groupedSummary.map((g) => (
                    <tr key={g.normalizedKey} className="border-b border-navy-800/60 hover:bg-navy-950/60">
                      <td className="py-3 px-4 font-bold text-white">{g.sampleName}</td>
                      <td className="py-3 px-4 text-xs text-slate-400">{[g.brand, g.packSize].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="py-3 px-4 font-semibold tabular-nums">{g.totalRequests}</td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${g.pendingRequests > 0 ? 'bg-amber-500/20 text-amber-300' : 'bg-navy-850 text-slate-400'}`}>
                          {g.pendingRequests}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-mint-400 font-bold tabular-nums">{g.totalQuantityRequested}</td>
                      <td className="py-3 px-4 tabular-nums">{g.uniqueCustomerCount}</td>
                      <td className="py-3 px-4 text-xs text-slate-400">
                        {g.latestRequestAt ? new Date(g.latestRequestAt).toLocaleDateString('en-IN') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Filters */}
          <div className="bg-navy-900 border border-navy-800 rounded-2xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <FiSearch className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search requested product, brand, pack size..."
                className="w-full pl-10 pr-4 py-2 bg-navy-950 border border-navy-800 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-mint-500"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {['all', 'pending', 'approved', 'fulfilled', 'rejected'].map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-all ${
                    statusFilter === st
                      ? 'bg-mint-500 text-navy-950'
                      : 'bg-navy-950 text-slate-400 border border-navy-800 hover:text-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Requests Table */}
          {loading ? (
            <CardListSkeleton count={4} />
          ) : requests.length === 0 ? (
            <EmptyState
              icon={<FiPackage />}
              title="No product requests found"
              description={statusFilter !== 'all' || search ? 'Try clearing the search query or choosing another status.' : 'Customer item requests will appear here as they are submitted.'}
              action={(statusFilter !== 'all' || search) ? {
                label: 'Reset Filters',
                onClick: () => { setStatusFilter('all'); setSearch(''); }
              } : undefined}
            />
          ) : (
            <div className="space-y-3">
              {requests.map((req) => {
                const eta = req.availabilityText || (req.expectedAvailabilityDate
                  ? new Date(req.expectedAvailabilityDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                  : '');
                return (
                  <div key={req._id} className="bg-navy-900 border border-navy-800 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-white">
                          {req.productName}
                          {req.packSize && <span className="text-sm font-medium text-slate-400 ml-1.5">({req.packSize})</span>}
                        </h3>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border capitalize ${STATUS_BADGE[req.status] || STATUS_BADGE.pending}`}>
                          {req.status}
                        </span>
                        <WhatsAppStatusPill req={req} />
                      </div>

                      <p className="text-xs text-slate-400">
                        Customer: <span className="text-slate-200 font-semibold">{req.user?.name || 'Unknown'}</span> ({req.user?.mobile || req.contactMobile || '—'})
                        {' · '}Qty: <span className="text-mint-400 font-bold">{req.quantityRequested} {req.unit}</span>
                        {req.brand && ` · Brand: ${req.brand}`}
                        {req.expectedPrice != null && ` · Expected ₹${req.expectedPrice}`}
                      </p>

                      {req.notes && (
                        <p className="text-xs text-slate-300 bg-navy-950 border border-navy-800 rounded-lg px-3 py-1.5 w-fit">
                          Customer note: {req.notes}
                        </p>
                      )}

                      {req.status === 'approved' && eta && (
                        <p className="text-xs text-mint-300 flex items-center gap-1.5">
                          <FiClock className="w-3.5 h-3.5" /> ETA: <strong>{eta}</strong>
                        </p>
                      )}

                      {req.status === 'rejected' && req.rejectionReason && (
                        <p className="text-xs text-rose-300">Rejection reason: {req.rejectionReason}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {req.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            onClick={() => openApprove(req)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-mint-500 hover:bg-mint-400 text-navy-950 font-bold text-xs transition-all"
                          >
                            <FiCheck className="w-4 h-4" /> Approve &amp; Set ETA
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(req);
                              setRejectForm({ rejectionReason: '', adminNotes: '', rejectGroup: false });
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-xs transition-all"
                          >
                            <FiX className="w-4 h-4" /> Reject
                          </button>
                        </>
                      )}
                      {['pending', 'approved'].includes(req.status) && (
                        <button
                          type="button"
                          onClick={() => handleFulfill(req)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-bold text-xs transition-all"
                        >
                          <FiPackage className="w-4 h-4" /> Mark In Stock
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {pagination.pages > 1 && (
                <div className="flex justify-center gap-2 pt-2 flex-wrap">
                  {Array.from({ length: pagination.pages }, (_, i) => (
                    <button
                      key={i + 1}
                      type="button"
                      onClick={() => fetchRequests(i + 1)}
                      className={`w-8 h-8 rounded-lg text-xs font-bold ${
                        pagination.page === i + 1 ? 'bg-mint-500 text-navy-950' : 'bg-navy-900 border border-navy-800 text-slate-300'
                      }`}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Approve Modal */}
      {approveTarget && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-navy-900 border border-navy-700 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-white">Approve Request — {approveTarget.productName}</h3>
            <form onSubmit={handleApproveSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Expected Availability Date</label>
                <input
                  type="date"
                  value={approveForm.expectedAvailabilityDate}
                  onChange={e => setApproveForm({ ...approveForm, expectedAvailabilityDate: e.target.value })}
                  className="w-full px-3 py-2 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Availability ETA Message (or e.g. &quot;in 2 days&quot;)</label>
                <input
                  type="text"
                  value={approveForm.availabilityText}
                  onChange={e => setApproveForm({ ...approveForm, availabilityText: e.target.value })}
                  placeholder="e.g., Available by Friday morning"
                  className="w-full px-3 py-2 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Admin Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={approveForm.adminNotes}
                  onChange={e => setApproveForm({ ...approveForm, adminNotes: e.target.value })}
                  placeholder="Internal procurement note"
                  className="w-full px-3 py-2 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={approveForm.approveGroup}
                  onChange={e => setApproveForm({ ...approveForm, approveGroup: e.target.checked })}
                  className="rounded text-mint-500"
                />
                Approve &amp; notify all pending customers requesting this same item
              </label>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setApproveTarget(null)} className="flex-1 py-2.5 rounded-xl border border-navy-700 text-xs font-bold text-slate-300">
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className="flex-1 py-2.5 rounded-xl bg-mint-500 text-navy-950 text-xs font-extrabold disabled:opacity-50">
                  {submitting ? 'Approving...' : 'Approve & Notify'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-navy-900 border border-navy-700 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-white">Reject Request — {rejectTarget.productName}</h3>
            <form onSubmit={handleRejectSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Reason for Customer (Optional)</label>
                <textarea
                  rows={3}
                  value={rejectForm.rejectionReason}
                  onChange={e => setRejectForm({ ...rejectForm, rejectionReason: e.target.value })}
                  placeholder="e.g., Discontinued by manufacturer"
                  className="w-full px-3 py-2 bg-navy-950 border border-navy-700 rounded-xl text-sm text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rejectForm.rejectGroup}
                  onChange={e => setRejectForm({ ...rejectForm, rejectGroup: e.target.checked })}
                  className="rounded text-rose-500"
                />
                Reject all pending requests for this exact item
              </label>
              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setRejectTarget(null)} className="flex-1 py-2.5 rounded-xl border border-navy-700 text-xs font-bold text-slate-300">
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-extrabold disabled:opacity-50">
                  {submitting ? 'Rejecting...' : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
