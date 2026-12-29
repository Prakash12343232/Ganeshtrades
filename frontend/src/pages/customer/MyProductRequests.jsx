import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { getMyProductRequests } from '../../services/api';
import ProductRequestModal from '../../components/customer/ProductRequestModal';
import toast from 'react-hot-toast';
import { FiPlus, FiClock, FiCheckCircle, FiXCircle, FiPackage, FiSearch } from 'react-icons/fi';
import { CardListSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

const STATUS_META = {
  pending: { label: 'Pending Review', badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30', icon: <FiClock className="w-3.5 h-3.5" /> },
  approved: { label: 'Approved', badge: 'bg-mint-500/15 text-mint-300 border-mint-500/30', icon: <FiCheckCircle className="w-3.5 h-3.5" /> },
  rejected: { label: 'Not Available', badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30', icon: <FiXCircle className="w-3.5 h-3.5" /> },
  fulfilled: { label: 'Now In Stock', badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40', icon: <FiPackage className="w-3.5 h-3.5" /> }
};

export default function MyProductRequests() {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });

  const fetchRequests = useCallback(async (nextPage = 1) => {
    setLoading(true);
    try {
      const params = { page: nextPage, limit: 20 };
      if (statusFilter) params.status = statusFilter;
      const { data } = await getMyProductRequests(params);
      const rows = data.data || [];
      setRequests(rows);
      setPagination(data.pagination || { total: rows.length, page: nextPage, pages: 1 });
    } catch {
      toast.error('Failed to load your product requests');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchRequests(1);
  }, [fetchRequests]);

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-fadeIn">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">My Product Requests</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Track items you asked Ganesh Trades to stock</p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-mint-500 hover:bg-mint-400 text-navy-950 font-bold rounded-xl text-sm shadow-lg shadow-mint-500/20 transition-all self-start sm:self-auto"
        >
          <FiPlus /> Request Product
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {[
          { value: '', label: 'All' },
          { value: 'pending', label: 'Pending' },
          { value: 'approved', label: 'Approved' },
          { value: 'fulfilled', label: 'In Stock' },
          { value: 'rejected', label: 'Rejected' }
        ].map(f => (
          <button
            key={f.value}
            type="button"
            onClick={() => setStatusFilter(f.value)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
              statusFilter === f.value
                ? 'bg-mint-500 text-navy-950 font-bold'
                : 'bg-white dark:bg-navy-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-navy-800 hover:border-mint-500/40'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <CardListSkeleton count={3} />
      ) : requests.length === 0 ? (
        <EmptyState
          icon={<FiSearch className="w-6 h-6" />}
          title="No product requests yet"
          description={
            statusFilter
              ? 'No requests match the selected status filter.'
              : 'Need an item we do not carry yet? Request a product and we will notify you with availability.'
          }
          action={{ label: 'Request a Product', onClick: () => setModalOpen(true), icon: <FiPlus /> }}
          secondaryAction={
            statusFilter ? { label: 'Show All Requests', onClick: () => setStatusFilter('') } : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {requests.map((req) => {
            const meta = STATUS_META[req.status] || STATUS_META.pending;
            const etaText = req.availabilityText || (req.expectedAvailabilityDate
              ? new Date(req.expectedAvailabilityDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
              : '');
            return (
              <div key={req._id} className="bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 rounded-2xl p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {req.productName}
                      {req.packSize && <span className="text-sm font-medium text-slate-500 dark:text-slate-400 ml-1.5">({req.packSize})</span>}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {req.brand ? `Brand: ${req.brand} · ` : ''}
                      Qty: {req.quantityRequested} {req.unit}
                      {req.expectedPrice != null ? ` · Target Price: ₹${req.expectedPrice}` : ''}
                      {' · '}Submitted {new Date(req.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </p>
                  </div>
                  <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${meta.badge}`}>
                    {meta.icon} {meta.label}
                  </span>
                </div>

                {req.notes && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-2 bg-slate-50 dark:bg-navy-950 rounded-lg px-3 py-2 border border-slate-100 dark:border-navy-800">
                    Note: {req.notes}
                  </p>
                )}

                {req.status === 'approved' && etaText && (
                  <div className="mt-3 p-3 rounded-xl bg-mint-500/10 border border-mint-500/30 text-xs text-mint-700 dark:text-mint-300 font-medium">
                    ✅ Approved — Expected availability: <strong>{etaText}</strong>
                  </div>
                )}

                {req.status === 'fulfilled' && (
                  <div className="mt-3 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-3">
                    <span className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">🎉 Product is now available in our store!</span>
                    <Link to={`/products?search=${encodeURIComponent(req.productName)}`} className="text-xs font-bold text-mint-600 dark:text-mint-400 hover:underline">
                      Find in Shop →
                    </Link>
                  </div>
                )}

                {req.status === 'rejected' && req.rejectionReason && (
                  <div className="mt-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
                    Reason: {req.rejectionReason}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>
                    WhatsApp Alert:{' '}
                    {req.whatsappConsent
                      ? (req.notificationLog?.whatsappStatus === 'sent'
                          ? '✅ Sent'
                          : req.notificationLog?.whatsappStatus === 'not_configured'
                            ? 'Opted-in (WhatsApp gateway not configured)'
                            : req.notificationLog?.whatsappStatus === 'failed'
                              ? `Delivery failed (${req.notificationLog?.whatsappError || 'error'})`
                              : 'Opted-in')
                      : 'Not opted in'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pagination.pages > 1 && (
        <div className="flex items-center justify-end gap-1 pt-2">
          <span className="text-xs text-slate-400 mr-2">Page {pagination.page} of {pagination.pages}</span>
          <button type="button" onClick={() => fetchRequests(Math.max(1, pagination.page - 1))} disabled={pagination.page <= 1}
            className="w-8 h-8 rounded-lg text-sm font-medium bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 text-slate-600 dark:text-slate-300 hover:border-mint-500/40 disabled:opacity-40"
            aria-label="Previous page">‹</button>
          {Array.from({ length: pagination.pages }, (_, i) => (
            <button key={i + 1} type="button" onClick={() => fetchRequests(i + 1)}
              className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${pagination.page === i + 1 ? 'bg-mint-500 text-navy-950 font-bold' : 'bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 text-slate-600 dark:text-slate-300 hover:border-mint-500/40'}`}>
              {i + 1}
            </button>
          ))}
          <button type="button" onClick={() => fetchRequests(Math.min(pagination.pages, pagination.page + 1))} disabled={pagination.page >= pagination.pages}
            className="w-8 h-8 rounded-lg text-sm font-medium bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 text-slate-600 dark:text-slate-300 hover:border-mint-500/40 disabled:opacity-40"
            aria-label="Next page">›</button>
        </div>
      )}

      <ProductRequestModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        onSuccess={() => fetchRequests(1)}
      />
    </div>
  );
}
