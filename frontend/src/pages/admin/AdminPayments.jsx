import { useState, useEffect } from 'react';
import { getPayments, getPendingPayments } from '../../services/api';
import { FiDollarSign } from 'react-icons/fi';
import { CardListSkeleton, TableSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

export default function AdminPayments() {
  const [payments, setPayments] = useState([]);
  const [pending, setPending] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('payments');
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [pendingPagination, setPendingPagination] = useState({ total: 0, page: 1, pages: 1 });

  const fetchPayments = (nextPage = 1) => {
    return getPayments({ page: nextPage, limit: 20 })
      .then(pRes => {
        const rows = pRes.data.data || [];
        setPayments(rows);
        setPagination(pRes.data.pagination || { total: rows.length, page: nextPage, pages: 1 });
      })
      .catch(() => {});
  };

  const fetchPending = (nextPage = 1) => {
    return getPendingPayments({ page: nextPage, limit: 20 })
      .then(pendRes => {
        const rows = pendRes.data.data || [];
        setPending(rows);
        setPendingPagination(pendRes.data.pagination || { total: rows.length, page: nextPage, pages: 1 });
      })
      .catch(() => {});
  };

  useEffect(() => {
    Promise.all([fetchPayments(1), fetchPending(1)]).finally(() => setLoading(false));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-bold text-gray-800 mb-6">Payments</h1>

      <div className="flex flex-wrap gap-2 mb-6">
        <button onClick={() => setTab('payments')} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === 'payments' ? 'bg-primary-600 text-white' : 'bg-white text-gray-600 border'}`}>All Payments</button>
        <button onClick={() => setTab('pending')} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === 'pending' ? 'bg-primary-600 text-white' : 'bg-white text-gray-600 border'}`}>
          Pending ({pendingPagination.total || pending.length})
        </button>
      </div>

      {loading ? (
        tab === 'payments' ? <TableSkeleton rows={5} cols={6} variant="light" /> : <CardListSkeleton count={4} variant="light" />
      ) : tab === 'payments' ? (
        payments.length === 0 ? (
          <EmptyState
            variant="light"
            icon={<FiDollarSign className="w-6 h-6" />}
            title="No payments recorded yet"
            description="Customer order payments and settlements will appear here."
            action={{ label: 'View Orders', to: '/admin/orders' }}
            secondaryAction={{ label: 'Check Pending Dues', onClick: () => setTab('pending') }}
          />
        ) : (
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="bg-gray-50 border-b">
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Customer</th>
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Order</th>
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Amount</th>
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Method</th>
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Status</th>
                  <th className="text-left py-3 px-4 font-medium text-gray-500">Date</th>
                </tr></thead>
                <tbody>
                  {payments.map(p => (
                    <tr key={p._id} className="border-b border-gray-50 hover:bg-gray-50">
                      <td className="py-3 px-4 font-medium">{p.user?.name}<br /><span className="text-xs text-gray-400">{p.user?.mobile}</span></td>
                      <td className="py-3 px-4">#{p.order?.orderNumber}</td>
                      <td className="py-3 px-4 font-semibold text-primary-600 tabular-nums">₹{p.amount}</td>
                      <td className="py-3 px-4 capitalize">{p.paymentMethod}</td>
                      <td className="py-3 px-4"><span className={`px-2 py-1 rounded-full text-xs font-medium capitalize ${p.paymentStatus === 'completed' ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>{p.paymentStatus}</span></td>
                      <td className="py-3 px-4 text-xs text-gray-500">{new Date(p.createdAt).toLocaleDateString('en-IN')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pagination.pages > 1 && (
              <div className="flex items-center justify-end gap-1 px-4 py-3 border-t border-gray-100">
                <span className="text-xs text-gray-400 mr-2">Page {pagination.page} of {pagination.pages}</span>
                <button onClick={() => fetchPayments(Math.max(1, pagination.page - 1))} disabled={pagination.page <= 1}
                  className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                  aria-label="Previous page">‹</button>
                {Array.from({ length: pagination.pages }, (_, i) => (
                  <button key={i + 1} onClick={() => fetchPayments(i + 1)}
                    className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${pagination.page === i + 1 ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                    {i + 1}
                  </button>
                ))}
                <button onClick={() => fetchPayments(Math.min(pagination.pages, pagination.page + 1))} disabled={pagination.page >= pagination.pages}
                  className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                  aria-label="Next page">›</button>
              </div>
            )}
          </div>
        )
      ) : (
        <div className="space-y-4">
          {pending.map(u => (
            <div key={u._id} className="bg-white rounded-xl border border-gray-100 p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center text-red-600 shrink-0"><FiDollarSign /></div>
                <div className="min-w-0"><p className="font-medium truncate">{u.name}</p><p className="text-xs text-gray-400 truncate">{u.mobile} • {u.customerType?.replace(/_/g, '/')}</p></div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-lg font-bold text-red-600 tabular-nums">₹{u.pendingAmount}</p>
                <p className="text-xs text-gray-400">pending</p>
              </div>
            </div>
          ))}
          {pending.length === 0 && (
            <EmptyState
              variant="light"
              icon="🎉"
              title="No pending payments"
              description="All customer accounts are settled up to date."
              action={{ label: 'View All Payments', onClick: () => setTab('payments') }}
            />
          )}
          {pendingPagination.pages > 1 && (
            <div className="flex items-center justify-end gap-1 px-4 py-3 bg-white rounded-xl border border-gray-100">
              <span className="text-xs text-gray-400 mr-2">Page {pendingPagination.page} of {pendingPagination.pages}</span>
              <button onClick={() => fetchPending(Math.max(1, pendingPagination.page - 1))} disabled={pendingPagination.page <= 1}
                className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                aria-label="Previous pending page">‹</button>
              {Array.from({ length: pendingPagination.pages }, (_, i) => (
                <button key={i + 1} onClick={() => fetchPending(i + 1)}
                  className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${pendingPagination.page === i + 1 ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                  {i + 1}
                </button>
              ))}
              <button onClick={() => fetchPending(Math.min(pendingPagination.pages, pendingPagination.page + 1))} disabled={pendingPagination.page >= pendingPagination.pages}
                className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                aria-label="Next pending page">›</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
