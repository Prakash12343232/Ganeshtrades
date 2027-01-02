import { useState, useEffect, useCallback } from 'react';
import {
  getUsers,
  createSettlement,
  getKhataCustomers,
  lockCustomerKhata,
  unlockCustomerKhata,
  getKhataHistory,
  getKhataTransactions
} from '../../services/api';
import toast from 'react-hot-toast';
import { FiDollarSign, FiLock, FiUnlock, FiSearch, FiClock, FiShield, FiX } from 'react-icons/fi';
import { CardListSkeleton, TableSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';
import { useDebounce } from '../../utils/useDebounce';

export default function AdminCredit() {
  const [activeTab, setActiveTab] = useState('accounts'); // 'accounts' | 'control' | 'history'

  // Legacy/Default Khata Accounts tab state (kept compatible with existing unit tests)
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [selectedUser, setSelectedUser] = useState(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');

  // Khata Control tab state
  const [khataCustomers, setKhataCustomers] = useState([]);
  const [khataSummary, setKhataSummary] = useState(null);
  const [khataPagination, setKhataPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [khataSearch, setKhataSearch] = useState('');
  const debouncedKhataSearch = useDebounce(khataSearch, 300);
  const [khataStatusFilter, setKhataStatusFilter] = useState('all');
  const [khataTypeFilter, setKhataTypeFilter] = useState('');
  const [khataLoading, setKhataLoading] = useState(false);

  // Lock/Unlock modal state
  const [lockModal, setLockModal] = useState(null); // { customer, mode: 'lock' | 'unlock' }
  const [lockReason, setLockReason] = useState('');
  const [lockSubmitting, setLockSubmitting] = useState(false);

  // Customer Khata history drawer/modal
  const [historyModal, setHistoryModal] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Global Khata Transaction & Lock History tab state
  const [globalHistory, setGlobalHistory] = useState({ transactions: [], auditLogs: [] });
  const [globalLoading, setGlobalLoading] = useState(false);

  const fetchCreditCustomers = useCallback((nextPage = 1) => {
    getUsers({ page: nextPage, limit: 20, hasCredit: true }).then(res => {
      const creditUsers = res.data.data.filter(u => u.creditBalance > 0 || u.creditLimit > 0);
      setCustomers(creditUsers);
      setPagination(res.data.pagination);
    }).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const fetchKhataControl = useCallback(async (nextPage = 1, overrideSearch) => {
    if (typeof getKhataCustomers !== 'function') return;
    setKhataLoading(true);
    try {
      const activeSearch = overrideSearch !== undefined ? overrideSearch : debouncedKhataSearch;
      const params = { page: nextPage, limit: 20, khataStatus: khataStatusFilter };
      if (activeSearch.trim()) params.search = activeSearch.trim();
      if (khataTypeFilter) params.customerType = khataTypeFilter;
      const { data } = await getKhataCustomers(params);
      setKhataCustomers(data.data || []);
      setKhataSummary(data.summary || null);
      setKhataPagination(data.pagination || { total: 0, page: 1, pages: 1 });
    } catch {
      toast.error('Failed to load Customer Khata Control list');
    } finally {
      setKhataLoading(false);
    }
  }, [debouncedKhataSearch, khataStatusFilter, khataTypeFilter]);

  const fetchGlobalTransactions = useCallback(async () => {
    if (typeof getKhataTransactions !== 'function') return;
    setGlobalLoading(true);
    try {
      const { data } = await getKhataTransactions({ limit: 30 });
      setGlobalHistory(data.data || { transactions: [], auditLogs: [] });
    } catch {
      toast.error('Failed to load Khata transaction history');
    } finally {
      setGlobalLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCreditCustomers();
  }, [fetchCreditCustomers]);

  useEffect(() => {
    if (activeTab === 'control') fetchKhataControl(1);
    if (activeTab === 'history') fetchGlobalTransactions();
  }, [activeTab, fetchKhataControl, fetchGlobalTransactions]);

  const handleSettlement = async (e) => {
    e.preventDefault();
    try {
      await createSettlement({
        userId: selectedUser._id,
        amount: Number(settleAmount),
        paymentMethod
      });
      toast.success('Settlement recorded');
      setSelectedUser(null);
      setSettleAmount('');
      fetchCreditCustomers(pagination.page);
      if (activeTab === 'control') fetchKhataControl(khataPagination.page);
    } catch (err) { toast.error(err.response?.data?.message || 'Failed'); }
  };

  const handleLockSubmit = async (e) => {
    e.preventDefault();
    if (!lockModal) return;
    const { customer, mode } = lockModal;
    const trimmedReason = lockReason.trim();
    if (trimmedReason.length < 3 || trimmedReason.length > 500) {
      toast.error(`Please enter a clear ${mode === 'lock' ? 'lock' : 'unlock'} reason (3 to 500 characters)`);
      return;
    }
    setLockSubmitting(true);
    try {
      if (mode === 'lock') {
        const { data } = await lockCustomerKhata(customer._id, { reason: trimmedReason });
        toast.success(data.message || 'Customer Khata locked');
      } else {
        const { data } = await unlockCustomerKhata(customer._id, { reason: trimmedReason });
        toast.success(data.message || 'Customer Khata unlocked');
      }
      setLockModal(null);
      setLockReason('');
      fetchCreditCustomers(pagination.page);
      if (activeTab === 'control') fetchKhataControl(khataPagination.page);
      if (activeTab === 'history') fetchGlobalTransactions();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setLockSubmitting(false);
    }
  };

  const openCustomerHistory = async (customer) => {
    if (typeof getKhataHistory !== 'function') return;
    setHistoryLoading(true);
    setHistoryModal({ customer, transactions: [], lockHistory: [] });
    try {
      const { data } = await getKhataHistory(customer._id, { limit: 25 });
      setHistoryModal({
        customer: data.data.customer,
        transactions: data.data.transactions || [],
        lockHistory: data.data.lockHistory || []
      });
    } catch {
      toast.error('Failed to load Khata history');
      setHistoryModal(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  if (loading) return <CardListSkeleton count={4} variant="light" />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Credit (Khata) System</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400">Manage credit settlements, individual Khata lock/unlock controls, and audit logs</p>
        </div>
        <div className="flex flex-wrap gap-2 bg-gray-100 dark:bg-navy-900 p-1 rounded-xl border border-gray-200 dark:border-navy-800">
          {[
            { id: 'accounts', label: 'Khata Accounts' },
            { id: 'control', label: 'Customer Khata Control' },
            { id: 'history', label: 'Transactions & Lock Logs' }
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === tab.id
                  ? 'bg-primary-600 dark:bg-mint-500 text-white dark:text-navy-950 shadow-sm'
                  : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab 1: Khata Accounts (default view) */}
      {activeTab === 'accounts' && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
            {customers.map(c => (
              <div key={c._id} className={`bg-white dark:bg-navy-900 rounded-2xl border p-5 ${c.khataLocked ? 'border-rose-300 dark:border-rose-500/40' : 'border-gray-100 dark:border-navy-800'}`}>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-primary-100 dark:bg-mint-500/20 rounded-full flex items-center justify-center text-primary-600 dark:text-mint-400 font-bold">{c.name[0]}</div>
                    <div>
                      <h3 className="font-semibold text-gray-800 dark:text-white">{c.name}</h3>
                      <p className="text-xs text-gray-400 capitalize">{c.customerType}</p>
                    </div>
                  </div>
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    c.khataLocked
                      ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                      : 'bg-emerald-100 text-emerald-700 dark:bg-mint-500/20 dark:text-mint-300'
                  }`}>
                    {c.khataLocked ? '🔒 Locked' : '🔓 Unlocked'}
                  </span>
                </div>
                {c.khataLocked && c.khataLockReason && (
                  <p className="text-xs text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/10 rounded-lg px-2.5 py-1.5 mb-3">
                    Reason: {c.khataLockReason}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2 mb-4 text-center">
                  <div className="bg-red-50 dark:bg-rose-500/10 p-2 rounded-lg">
                    <p className="text-lg font-bold text-red-600 dark:text-rose-400">₹{c.creditBalance}</p>
                    <p className="text-xs text-gray-500 dark:text-slate-400">Balance Owed</p>
                  </div>
                  <div className="bg-green-50 dark:bg-mint-500/10 p-2 rounded-lg">
                    <p className="text-lg font-bold text-green-600 dark:text-mint-400">₹{c.creditLimit}</p>
                    <p className="text-xs text-gray-500 dark:text-slate-400">Credit Limit</p>
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  {c.creditBalance > 0 && (
                    <button onClick={() => { setSelectedUser(c); setSettleAmount(c.creditBalance); }}
                      className="w-full py-2 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 flex items-center justify-center gap-2">
                      <FiDollarSign /> Settle Payment
                    </button>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => { setLockModal({ customer: c, mode: c.khataLocked ? 'unlock' : 'lock' }); setLockReason(''); }}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 border ${
                        c.khataLocked
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-mint-500/10 dark:text-mint-300 dark:border-mint-500/30'
                          : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30'
                      }`}
                    >
                      {c.khataLocked ? <><FiUnlock className="w-3.5 h-3.5" /> Unlock Khata</> : <><FiLock className="w-3.5 h-3.5" /> Lock Khata</>}
                    </button>
                    {typeof getKhataHistory === 'function' && (
                      <button
                        type="button"
                        onClick={() => openCustomerHistory(c)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-gray-200 dark:border-navy-700 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-navy-800"
                      >
                        History
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {customers.length === 0 && (
              <div className="col-span-full">
                <EmptyState
                  icon={<FiDollarSign className="w-6 h-6" />}
                  title="No credit accounts found"
                  description="Customers with an active credit balance or credit limit will show here."
                  action={{ label: 'Open Khata Control', onClick: () => setActiveTab('control') }}
                />
              </div>
            )}
          </div>

          {pagination.pages > 1 && (
            <div className="flex items-center justify-end gap-1 pt-4 pb-2">
              <span className="text-xs text-gray-400 mr-2">Page {pagination.page} of {pagination.pages}</span>
              <button onClick={() => fetchCreditCustomers(Math.max(1, pagination.page - 1))} disabled={pagination.page <= 1}
                className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                aria-label="Previous page">‹</button>
              {Array.from({ length: pagination.pages }, (_, i) => (
                <button key={i + 1} onClick={() => fetchCreditCustomers(i + 1)}
                  className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${pagination.page === i + 1 ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                  {i + 1}
                </button>
              ))}
              <button onClick={() => fetchCreditCustomers(Math.min(pagination.pages, pagination.page + 1))} disabled={pagination.page >= pagination.pages}
                className="w-8 h-8 rounded-lg text-sm font-medium bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40"
                aria-label="Next page">›</button>
            </div>
          )}
        </>
      )}

      {/* Tab 2: Dedicated Customer Khata Control */}
      {activeTab === 'control' && (
        <div className="space-y-5">
          {khataSummary && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 p-4">
                <p className="text-xs text-gray-500 dark:text-slate-400">Registered Customers</p>
                <p className="text-2xl font-bold text-gray-800 dark:text-white mt-1">{khataSummary.totalCustomers}</p>
              </div>
              <div className="bg-white dark:bg-navy-900 rounded-2xl border border-rose-200 dark:border-rose-500/30 p-4">
                <p className="text-xs text-rose-600 dark:text-rose-400 font-semibold">Locked Khata Accounts</p>
                <p className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">{khataSummary.lockedCount}</p>
              </div>
              <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 p-4">
                <p className="text-xs text-gray-500 dark:text-slate-400">Total Khata Credit Balance</p>
                <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">₹{Number(khataSummary.totalCreditBalance || 0).toLocaleString('en-IN')}</p>
              </div>
              <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 p-4">
                <p className="text-xs text-gray-500 dark:text-slate-400">Other Pending Dues</p>
                <p className="text-2xl font-bold text-gray-800 dark:text-white mt-1">₹{Number(khataSummary.totalPendingAmount || 0).toLocaleString('en-IN')}</p>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <FiSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={khataSearch}
                onChange={e => setKhataSearch(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') fetchKhataControl(1, khataSearch); }}
                placeholder="Search customer by name, phone, email..."
                className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-navy-900 border border-gray-200 dark:border-navy-800 rounded-xl text-sm text-gray-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
              />
            </div>
            <select
              value={khataTypeFilter}
              onChange={e => setKhataTypeFilter(e.target.value)}
              className="px-3.5 py-2.5 bg-white dark:bg-navy-900 border border-gray-200 dark:border-navy-800 rounded-xl text-sm text-gray-700 dark:text-slate-200"
            >
              <option value="">All Customer Types</option>
              <option value="public">Public</option>
              <option value="hotel">Hotel</option>
              <option value="pg_hostel">PG / Hostel</option>
            </select>
            <select
              value={khataStatusFilter}
              onChange={e => setKhataStatusFilter(e.target.value)}
              className="px-3.5 py-2.5 bg-white dark:bg-navy-900 border border-gray-200 dark:border-navy-800 rounded-xl text-sm text-gray-700 dark:text-slate-200"
            >
              <option value="all">All Khata Statuses</option>
              <option value="locked">Locked Only</option>
              <option value="unlocked">Unlocked Only</option>
              <option value="with_balance">With Outstanding Balance</option>
            </select>
          </div>

          <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 overflow-hidden shadow-sm">
            {khataLoading ? (
              <TableSkeleton rows={5} cols={8} />
            ) : khataCustomers.length === 0 ? (
              <EmptyState
                compact
                icon={<FiSearch />}
                title="No customers match your filter"
                description="Try clearing the search query or choosing a different Khata status filter."
                action={(khataSearch || khataStatusFilter !== 'all' || khataTypeFilter) ? {
                  label: 'Reset Filters',
                  onClick: () => { setKhataSearch(''); setKhataStatusFilter('all'); setKhataTypeFilter(''); }
                } : undefined}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 dark:bg-navy-950 border-b border-gray-100 dark:border-navy-800 text-gray-500 dark:text-slate-400 text-xs uppercase">
                      <th className="text-left py-3 px-4">Customer</th>
                      <th className="text-left py-3 px-4">Phone</th>
                      <th className="text-left py-3 px-4">Type</th>
                      <th className="text-left py-3 px-4">Khata Balance</th>
                      <th className="text-left py-3 px-4">Limit</th>
                      <th className="text-left py-3 px-4">Last Payment</th>
                      <th className="text-left py-3 px-4">Khata Status</th>
                      <th className="text-right py-3 px-4">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-navy-800">
                    {khataCustomers.map(c => (
                      <tr key={c._id} className="hover:bg-gray-50 dark:hover:bg-navy-850/60">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-gray-800 dark:text-white">{c.name}</p>
                          {c.khataLocked && c.khataLockReason && (
                            <p className="text-[11px] text-rose-500 dark:text-rose-300 mt-0.5 line-clamp-1">Reason: {c.khataLockReason}</p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-gray-600 dark:text-slate-300">{c.mobile || '—'}</td>
                        <td className="py-3 px-4 capitalize text-xs text-gray-600 dark:text-slate-300">{c.customerType?.replace('_', '/')}</td>
                        <td className="py-3 px-4 font-bold text-rose-600 dark:text-rose-400 tabular-nums">₹{Number(c.creditBalance || 0).toLocaleString('en-IN')}</td>
                        <td className="py-3 px-4 text-gray-700 dark:text-slate-300 tabular-nums">₹{Number(c.creditLimit || 0).toLocaleString('en-IN')}</td>
                        <td className="py-3 px-4 text-xs text-gray-500 dark:text-slate-400">
                          {c.lastPaymentDate ? new Date(c.lastPaymentDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No payment yet'}
                        </td>
                        <td className="py-3 px-4">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                            c.khataLocked
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-mint-500/20 dark:text-mint-300'
                          }`}>
                            {c.khataLocked ? <><FiLock className="w-3 h-3" /> Locked</> : <><FiUnlock className="w-3 h-3" /> Unlocked</>}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {c.creditBalance > 0 && (
                              <button
                                type="button"
                                onClick={() => { setSelectedUser(c); setSettleAmount(c.creditBalance); }}
                                className="px-2.5 py-1.5 rounded-lg bg-primary-50 text-primary-700 dark:bg-mint-500/15 dark:text-mint-300 text-xs font-semibold hover:opacity-80"
                              >
                                Settle
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => { setLockModal({ customer: c, mode: c.khataLocked ? 'unlock' : 'lock' }); setLockReason(''); }}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold min-w-[68px] ${
                                c.khataLocked
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'bg-rose-600 text-white hover:bg-rose-700'
                              }`}
                            >
                              {c.khataLocked ? 'Unlock' : 'Lock'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openCustomerHistory(c)}
                              className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-navy-700 text-xs font-semibold text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-navy-800"
                            >
                              Audit
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {khataPagination.pages > 1 && (
            <div className="flex justify-end gap-1.5 flex-wrap">
              {Array.from({ length: khataPagination.pages }, (_, i) => (
                <button
                  key={i + 1}
                  type="button"
                  onClick={() => fetchKhataControl(i + 1)}
                  className={`w-8 h-8 rounded-lg text-xs font-bold ${khataPagination.page === i + 1 ? 'bg-mint-500 text-navy-950' : 'bg-gray-100 dark:bg-navy-800 text-gray-600 dark:text-slate-300'}`}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Global Khata Transactions & Lock Audit Logs */}
      {activeTab === 'history' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 p-5">
            <h2 className="font-bold text-gray-800 dark:text-white mb-4 flex items-center gap-2">
              <FiClock className="text-mint-500" /> Recent Khata Transactions
            </h2>
            {globalLoading ? (
              <CardListSkeleton count={3} />
            ) : globalHistory.transactions.length === 0 ? (
              <EmptyState
                compact
                icon={<FiClock />}
                title="No Khata transactions yet"
                description="Credit debits and settlements will appear here once recorded."
              />
            ) : (
              <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
                {globalHistory.transactions.map(t => (
                  <div key={t._id} className="p-3 rounded-xl bg-gray-50 dark:bg-navy-950 border border-gray-100 dark:border-navy-800 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-gray-800 dark:text-white">{t.user?.name || 'Customer'}</p>
                      <p className="text-xs text-gray-500 dark:text-slate-400">{t.description || t.type}</p>
                      <p className="text-[11px] text-gray-400">{new Date(t.createdAt).toLocaleString('en-IN')}</p>
                    </div>
                    <span className={`font-bold text-sm tabular-nums ${t.type === 'debit' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-mint-400'}`}>
                      {t.type === 'debit' ? '+' : '-'}₹{t.amount}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-navy-900 rounded-2xl border border-gray-100 dark:border-navy-800 p-5">
            <h2 className="font-bold text-gray-800 dark:text-white mb-4 flex items-center gap-2">
              <FiShield className="text-mint-500" /> Khata Lock / Unlock Audit Logs
            </h2>
            {globalLoading ? (
              <CardListSkeleton count={3} />
            ) : globalHistory.auditLogs.length === 0 ? (
              <EmptyState
                compact
                icon={<FiShield />}
                title="No lock or unlock actions recorded"
                description="Audit entries appear automatically whenever a customer Khata is locked or unlocked."
              />
            ) : (
              <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
                {globalHistory.auditLogs.map(log => (
                  <div key={log._id} className="p-3 rounded-xl bg-gray-50 dark:bg-navy-950 border border-gray-100 dark:border-navy-800 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-gray-800 dark:text-white">{log.customer?.name || 'Customer'}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        log.action === 'locked'
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-mint-500/20 dark:text-mint-300'
                      }`}>
                        {log.action}
                      </span>
                    </div>
                    {log.reason && <p className="text-xs text-gray-600 dark:text-slate-300">Reason: {log.reason}</p>}
                    <p className="text-[11px] text-gray-400">
                      By {log.performedBy?.name || 'Admin'} · Balance at action: ₹{log.outstandingBalanceAtAction || 0} · {new Date(log.createdAt).toLocaleString('en-IN')}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Settlement Modal */}
      {selectedUser && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl w-full max-w-md p-6 border border-gray-100 dark:border-navy-800">
            <h2 className="text-xl font-bold text-gray-800 dark:text-white mb-4">Settle Khata - {selectedUser.name}</h2>
            <form onSubmit={handleSettlement} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Amount</label>
                <input type="number" value={settleAmount} onChange={e => setSettleAmount(e.target.value)} max={selectedUser.creditBalance} required
                  className="w-full px-4 py-3 border border-gray-200 dark:border-navy-700 bg-white dark:bg-navy-950 text-gray-900 dark:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">Payment Method</label>
                <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}
                  className="w-full px-4 py-3 border border-gray-200 dark:border-navy-700 bg-white dark:bg-navy-950 text-gray-900 dark:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-400">
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                </select>
              </div>
              <div className="flex gap-3 mt-6">
                <button type="button" onClick={() => setSelectedUser(null)} className="flex-1 py-3 bg-gray-100 dark:bg-navy-800 text-gray-700 dark:text-slate-300 rounded-xl font-medium">Cancel</button>
                <button type="submit" className="flex-1 py-3 bg-primary-600 text-white rounded-xl font-medium">Record Payment</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Lock / Unlock Khata Modal */}
      {lockModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl w-full max-w-md p-6 border border-gray-100 dark:border-navy-800 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-gray-800 dark:text-white">
                {lockModal.mode === 'lock' ? '🔒 Lock Customer Khata' : '🔓 Unlock Customer Khata'}
              </h2>
              <button type="button" onClick={() => setLockModal(null)} className="p-1 text-gray-400 hover:text-gray-600">
                <FiX />
              </button>
            </div>
            <p className="text-xs text-gray-500 dark:text-slate-400 mb-4">
              Customer: <strong>{lockModal.customer.name}</strong> · Current Khata Balance: <strong>₹{lockModal.customer.creditBalance || 0}</strong>.
              {lockModal.mode === 'lock'
                ? ' Locking prevents new credit (udhaar) orders while preserving login, past balances, prepaid, and COD ordering.'
                : ' Unlocking restores eligible credit ordering within their credit limit.'}
            </p>
            <form onSubmit={handleLockSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                  {lockModal.mode === 'lock' ? 'Reason for Locking Khata *' : 'Reason for Unlocking Khata *'}
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  maxLength={500}
                  value={lockReason}
                  onChange={e => setLockReason(e.target.value)}
                  placeholder={lockModal.mode === 'lock' ? 'e.g., Overdue monthly balance pending settlement' : 'e.g., Partial payment received'}
                  className="w-full px-3.5 py-2.5 border border-gray-200 dark:border-navy-700 bg-white dark:bg-navy-950 text-gray-900 dark:text-white rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setLockModal(null)} className="flex-1 py-2.5 rounded-xl bg-gray-100 dark:bg-navy-800 text-gray-700 dark:text-slate-300 font-semibold text-sm">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={lockSubmitting}
                  className={`flex-1 py-2.5 rounded-xl text-white font-bold text-sm disabled:opacity-50 ${
                    lockModal.mode === 'lock' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {lockSubmitting ? 'Saving...' : lockModal.mode === 'lock' ? 'Confirm Lock' : 'Confirm Unlock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Customer Khata History Modal */}
      {historyModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl w-full max-w-2xl p-6 border border-gray-100 dark:border-navy-800 max-h-[85vh] overflow-y-auto shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-bold text-gray-800 dark:text-white">Khata Audit History — {historyModal.customer?.name}</h2>
                <p className="text-xs text-gray-500 dark:text-slate-400">
                  Balance: ₹{historyModal.customer?.creditBalance || 0} / Limit: ₹{historyModal.customer?.creditLimit || 0}
                </p>
              </div>
              <button type="button" onClick={() => setHistoryModal(null)} className="p-1.5 text-gray-400 hover:text-gray-600">
                <FiX className="w-5 h-5" />
              </button>
            </div>
            {historyLoading ? (
              <p className="text-center py-8 text-gray-400">Loading history...</p>
            ) : (
              <div className="space-y-5">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-2">Lock / Unlock Events</h3>
                  {historyModal.lockHistory.length === 0 ? (
                    <p className="text-xs text-gray-400">No lock/unlock actions recorded.</p>
                  ) : (
                    <div className="space-y-2">
                      {historyModal.lockHistory.map(ev => (
                        <div key={ev._id} className="p-3 rounded-xl bg-gray-50 dark:bg-navy-950 border border-gray-100 dark:border-navy-800 text-xs">
                          <div className="flex justify-between font-bold">
                            <span className={ev.action === 'locked' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-mint-400'}>
                              {ev.action.toUpperCase()}
                            </span>
                            <span className="text-gray-400">{new Date(ev.createdAt).toLocaleString('en-IN')}</span>
                          </div>
                          {ev.reason && <p className="text-gray-600 dark:text-slate-300 mt-1">Reason: {ev.reason}</p>}
                          <p className="text-gray-400 mt-1">By: {ev.performedBy?.name || 'Admin'} · Balance: ₹{ev.outstandingBalanceAtAction || 0}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-2">Credit Ledger Transactions</h3>
                  {historyModal.transactions.length === 0 ? (
                    <p className="text-xs text-gray-400">No credit transactions recorded.</p>
                  ) : (
                    <div className="space-y-2">
                      {historyModal.transactions.map(t => (
                        <div key={t._id} className="p-3 rounded-xl bg-gray-50 dark:bg-navy-950 border border-gray-100 dark:border-navy-800 flex justify-between items-center text-xs">
                          <div>
                            <p className="font-semibold text-gray-800 dark:text-white">{t.description || t.type}</p>
                            <p className="text-gray-400">{new Date(t.createdAt).toLocaleString('en-IN')}</p>
                          </div>
                          <span className={`font-bold ${t.type === 'debit' ? 'text-rose-600' : 'text-emerald-600'}`}>
                            {t.type === 'debit' ? '+' : '-'}₹{t.amount}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
