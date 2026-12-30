import { useState, useEffect } from 'react';
import { getPayments, getPendingPayments, getSettings, updateSettings } from '../../services/api';
import toast from 'react-hot-toast';
import { FiDollarSign, FiSettings, FiSave } from 'react-icons/fi';
import { CardListSkeleton, TableSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

export default function AdminPayments() {
  const [payments, setPayments] = useState([]);
  const [pending, setPending] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('payments');
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [pendingPagination, setPendingPagination] = useState({ total: 0, page: 1, pages: 1 });

  // Payment Settings (UPI QR/ID + Cashfree ON/OFF toggle)
  const [upiId, setUpiId] = useState('');
  const [upiMerchantName, setUpiMerchantName] = useState('Ganesh Trades');
  const [upiQrImageUrl, setUpiQrImageUrl] = useState('');
  const [isCashfreeEnabled, setIsCashfreeEnabled] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);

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
    const loadSettings = typeof getSettings === 'function'
      ? getSettings()
          .then((res) => {
            const s = res?.data?.data;
            if (s) {
              setUpiId(s.upiId || '');
              setUpiMerchantName(s.upiMerchantName || 'Ganesh Trades');
              setUpiQrImageUrl(s.upiQrImageUrl || '');
              setIsCashfreeEnabled(Boolean(s.isCashfreeEnabled));
            }
          })
          .catch(() => {})
      : Promise.resolve();

    Promise.all([fetchPayments(1), fetchPending(1), loadSettings]).finally(() => setLoading(false));
  }, []);

  const handleSavePaymentSettings = async (e) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const { data } = await updateSettings({
        upiId: upiId.trim(),
        upiMerchantName: upiMerchantName.trim() || 'Ganesh Trades',
        upiQrImageUrl: upiQrImageUrl.trim(),
        isCashfreeEnabled
      });
      const updated = data?.data;
      if (updated) {
        setUpiId(updated.upiId || '');
        setUpiMerchantName(updated.upiMerchantName || 'Ganesh Trades');
        setUpiQrImageUrl(updated.upiQrImageUrl || '');
        setIsCashfreeEnabled(Boolean(updated.isCashfreeEnabled));
      }
      toast.success('Payment settings saved');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save payment settings');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between flex-wrap gap-3 mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Payments</h1>
        <button
          type="button"
          onClick={() => setShowSettingsPanel((v) => !v)}
          className="px-4 py-2 rounded-xl text-sm font-semibold border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 flex items-center gap-2 cursor-pointer"
        >
          <FiSettings className="w-4 h-4 text-primary-600" />
          Payment Settings (UPI &amp; Cashfree: {isCashfreeEnabled ? 'ON' : 'OFF'})
        </button>
      </div>

      {showSettingsPanel && (
        <form onSubmit={handleSavePaymentSettings} className="bg-white rounded-2xl border border-gray-200 p-5 mb-6 space-y-4 shadow-sm">
          <div className="flex items-center justify-between gap-3 flex-wrap border-b border-gray-100 pb-3">
            <div>
              <h2 className="font-bold text-gray-800">UPI QR / UPI ID &amp; Gateway Settings</h2>
              <p className="text-xs text-gray-500">Customers pay via your UPI ID/QR and orders stay pending until you confirm money in bank.</p>
            </div>
            <label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isCashfreeEnabled}
                onChange={(e) => setIsCashfreeEnabled(e.target.checked)}
                className="w-4 h-4 rounded text-primary-600"
              />
              Enable Cashfree Gateway
            </label>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">Merchant UPI ID</label>
              <input
                type="text"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="e.g. yourname@okicici"
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-400"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">Merchant Display Name</label>
              <input
                type="text"
                value={upiMerchantName}
                onChange={(e) => setUpiMerchantName(e.target.value)}
                placeholder="Ganesh Trades"
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-400"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">Custom QR Image URL (optional)</label>
              <input
                type="text"
                value={upiQrImageUrl}
                onChange={(e) => setUpiQrImageUrl(e.target.value)}
                placeholder="Auto-generated from UPI ID if blank"
                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary-400"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingSettings}
              className="px-5 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <FiSave className="w-4 h-4" /> {savingSettings ? 'Saving...' : 'Save Payment Settings'}
            </button>
          </div>
        </form>
      )}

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
