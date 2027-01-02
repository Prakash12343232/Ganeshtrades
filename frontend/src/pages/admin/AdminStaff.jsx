import { useState, useEffect } from 'react';
import { getStaff, createStaff, updateStaff, getPartners, createPartner, updatePartner } from '../../services/api';
import { FiUsers, FiPlus, FiToggleRight, FiToggleLeft, FiTruck, FiRefreshCw } from 'react-icons/fi';
import toast from 'react-hot-toast';
import { CardListSkeleton } from '../../components/common/Skeleton';
import EmptyState from '../../components/common/EmptyState';

const TAB_STAFF = 'staff';
const TAB_PARTNERS = 'partners';

const CATEGORY_LABELS = { shop: '🏪 Shop', delivery: '🚚 Delivery', hybrid: '⚡ Hybrid' };
const ENG_LABELS = { internal: 'Internal', external: 'External' };

export default function AdminStaff() {
  const [tab, setTab] = useState(TAB_STAFF);

  // Staff state
  const [staff, setStaff] = useState([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [staffPagination, setStaffPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [showCreateStaff, setShowCreateStaff] = useState(false);
  const [staffForm, setStaffForm] = useState({ name: '', mobile: '', email: '', password: '', category: 'delivery', engagementType: 'internal', partnerOrgId: '', employeeId: '', designation: '', notes: '' });
  const [staffSubmitting, setStaffSubmitting] = useState(false);

  // Partners state
  const [partners, setPartners] = useState([]);
  const [partnersLoading, setPartnersLoading] = useState(true);
  const [partnersPagination, setPartnersPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [showCreatePartner, setShowCreatePartner] = useState(false);
  const [partnerForm, setPartnerForm] = useState({ name: '', contactPerson: '', mobile: '', email: '', address: '', notes: '' });
  const [partnerSubmitting, setPartnerSubmitting] = useState(false);

  const loadStaff = (nextPage = 1) => {
    setStaffLoading(true);
    getStaff({ page: nextPage, limit: 20 })
      .then(r => {
        const rows = r.data.data || [];
        setStaff(rows);
        setStaffPagination(r.data.pagination || { total: rows.length, page: nextPage, pages: 1 });
      })
      .catch(() => toast.error('Failed to load staff'))
      .finally(() => setStaffLoading(false));
  };
  const loadPartners = (nextPage = 1) => {
    setPartnersLoading(true);
    getPartners({ page: nextPage, limit: 20 })
      .then(r => {
        const rows = r.data.data || [];
        setPartners(rows);
        setPartnersPagination(r.data.pagination || { total: rows.length, page: nextPage, pages: 1 });
      })
      .catch(() => toast.error('Failed to load partners'))
      .finally(() => setPartnersLoading(false));
  };

  useEffect(() => { loadStaff(1); loadPartners(1); }, []);

  const handleCreateStaff = async (e) => {
    e.preventDefault();
    setStaffSubmitting(true);
    try {
      await createStaff({
        ...staffForm,
        name: staffForm.name.trim(),
        mobile: staffForm.mobile.trim(),
        email: staffForm.email.trim(),
        employeeId: staffForm.employeeId.trim(),
        designation: staffForm.designation.trim(),
        notes: staffForm.notes.trim()
      });
      toast.success('Staff member created!');
      setShowCreateStaff(false);
      setStaffForm({ name: '', mobile: '', email: '', password: '', category: 'delivery', engagementType: 'internal', partnerOrgId: '', employeeId: '', designation: '', notes: '' });
      loadStaff(1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create staff');
    } finally {
      setStaffSubmitting(false);
    }
  };

  const toggleStaffActive = async (profile) => {
    const prevStaff = staff;
    const nextActive = !profile.isActive;
    setStaff(curr => curr.map(s => (s._id === profile._id ? { ...s, isActive: nextActive } : s)));
    try {
      await updateStaff(profile._id, { isActive: nextActive });
      toast.success(`Staff ${profile.isActive ? 'deactivated' : 'activated'}`);
    } catch {
      setStaff(prevStaff);
      toast.error('Failed to update staff status');
    }
  };

  const handleCreatePartner = async (e) => {
    e.preventDefault();
    setPartnerSubmitting(true);
    try {
      await createPartner(partnerForm);
      toast.success('Delivery partner created!');
      setShowCreatePartner(false);
      setPartnerForm({ name: '', contactPerson: '', mobile: '', email: '', address: '', notes: '' });
      loadPartners(1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create partner');
    } finally {
      setPartnerSubmitting(false);
    }
  };

  const togglePartnerActive = async (partner) => {
    const prevPartners = partners;
    const nextActive = !partner.isActive;
    setPartners(curr => curr.map(p => (p._id === partner._id ? { ...p, isActive: nextActive } : p)));
    try {
      await updatePartner(partner._id, { isActive: nextActive });
      toast.success(`Partner ${partner.isActive ? 'deactivated' : 'activated'}`);
    } catch {
      setPartners(prevPartners);
      toast.error('Failed to update partner status');
    }
  };

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Staff Management</h1>
          <p className="text-sm text-slate-400 mt-0.5">Manage delivery workers and external partners</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-navy-900 rounded-xl p-1 w-full sm:w-fit overflow-x-auto">
        <button type="button" onClick={() => setTab(TAB_STAFF)}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-all ${tab === TAB_STAFF ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'}`}>
          <FiUsers /> Staff Members
        </button>
        <button type="button" onClick={() => setTab(TAB_PARTNERS)}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-all ${tab === TAB_PARTNERS ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'}`}>
          <FiTruck /> Delivery Partners
        </button>
      </div>

      {/* ── STAFF TAB ── */}
      {tab === TAB_STAFF && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <h2 className="font-bold text-white tabular-nums">Staff Members ({staffPagination.total || staff.length})</h2>
            <div className="flex gap-2">
              <button type="button" onClick={() => loadStaff(staffPagination.page)} aria-label="Refresh staff list" className="p-2 text-slate-400 hover:text-purple-400 transition-colors"><FiRefreshCw /></button>
              <button type="button" onClick={() => setShowCreateStaff(true)}
                className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-sm font-bold transition-all">
                <FiPlus /> Add Staff
              </button>
            </div>
          </div>

          {/* Create Staff Modal */}
          {showCreateStaff && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
              <form onSubmit={handleCreateStaff} className="bg-navy-900 border border-navy-700 rounded-2xl w-full max-w-lg p-6 space-y-4 my-auto">
                <h3 className="text-lg font-bold text-white">Add New Staff Member</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="text-xs text-slate-400 mb-1 block">Full Name *</label>
                    <input required value={staffForm.name} onChange={e => setStaffForm(p => ({ ...p, name: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="Rider / Worker name" />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Mobile *</label>
                    <input required type="tel" inputMode="numeric" value={staffForm.mobile} onChange={e => setStaffForm(p => ({ ...p, mobile: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="9876543210" />
                    <p className="text-[11px] text-slate-500 mt-1">Staff isi mobile number se login karega.</p>
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Email</label>
                    <input type="email" value={staffForm.email} onChange={e => setStaffForm(p => ({ ...p, email: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="rider@example.com" />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Password *</label>
                    <input required type="password" minLength={8} value={staffForm.password} onChange={e => setStaffForm(p => ({ ...p, password: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="Min 8 chars" />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Category</label>
                    <select value={staffForm.category} onChange={e => setStaffForm(p => ({ ...p, category: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500">
                      <option value="delivery">Delivery</option>
                      <option value="shop">Shop</option>
                      <option value="hybrid">Hybrid</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Engagement</label>
                    <select value={staffForm.engagementType} onChange={e => setStaffForm(p => ({ ...p, engagementType: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500">
                      <option value="internal">Internal</option>
                      <option value="external">External</option>
                    </select>
                  </div>
                  {staffForm.engagementType === 'external' && (
                    <div className="sm:col-span-2">
                      <label className="text-xs text-slate-400 mb-1 block">Delivery Partner *</label>
                      <select required value={staffForm.partnerOrgId} onChange={e => setStaffForm(p => ({ ...p, partnerOrgId: e.target.value }))}
                        className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500">
                        <option value="">Select delivery partner</option>
                        {partners.filter(p => p.isActive).map(p => (
                          <option key={p._id} value={p._id}>{p.name}</option>
                        ))}
                      </select>
                      {partners.filter(p => p.isActive).length === 0 && (
                        <p className="text-[11px] text-amber-400 mt-1">No active delivery partner yet. Add one in the Delivery Partners tab first.</p>
                      )}
                    </div>
                  )}
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Employee ID</label>
                    <input value={staffForm.employeeId} onChange={e => setStaffForm(p => ({ ...p, employeeId: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="Optional" />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 block">Designation</label>
                    <input value={staffForm.designation} onChange={e => setStaffForm(p => ({ ...p, designation: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder="Delivery Rider" />
                  </div>
                </div>
                <div className="flex gap-2 pt-2">
                  <button type="button" onClick={() => setShowCreateStaff(false)} className="flex-1 py-2 rounded-xl border border-navy-600 text-slate-400 hover:bg-navy-800 text-sm font-semibold transition-all">Cancel</button>
                  <button type="submit" disabled={staffSubmitting} className="flex-1 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-sm font-bold disabled:opacity-50 transition-all">
                    {staffSubmitting ? 'Creating...' : 'Create Staff'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Staff list */}
          {staffLoading ? (
            <CardListSkeleton count={4} />
          ) : staff.length === 0 ? (
            <EmptyState
              icon={<FiUsers />}
              title="No staff members yet"
              description="Add your first delivery rider or shop worker to manage assignments."
              action={{ label: 'Add Staff', onClick: () => setShowCreateStaff(true), icon: <FiPlus /> }}
            />
          ) : (
            <div className="space-y-2">
              {staff.map(p => (
                <div key={p._id} className="bg-navy-900 border border-navy-800 rounded-xl p-4 flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-purple-600/20 border border-purple-500/30 flex items-center justify-center text-purple-300 font-bold text-sm shrink-0">
                      {p.user?.name?.[0] || '?'}
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-white text-sm truncate">{p.user?.name}</p>
                      <p className="text-xs text-slate-400 truncate">{p.user?.mobile || p.user?.email}</p>
                      <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                        <span className="text-xs text-purple-400 font-medium">{CATEGORY_LABELS[p.category]}</span>
                        <span className="text-xs text-slate-500">·</span>
                        <span className="text-xs text-slate-500">{ENG_LABELS[p.engagementType]}</span>
                        {p.designation && <><span className="text-xs text-slate-500">·</span><span className="text-xs text-slate-400">{p.designation}</span></>}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2 py-0.5 rounded-lg text-xs font-semibold min-w-[66px] text-center ${p.isActive ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                      {p.isActive ? 'Active' : 'Inactive'}
                    </span>
                    <button type="button" onClick={() => toggleStaffActive(p)} title={p.isActive ? 'Deactivate' : 'Activate'}
                      aria-label={`${p.isActive ? 'Deactivate' : 'Activate'} ${p.user?.name || 'staff member'}`}
                      aria-pressed={Boolean(p.isActive)}
                      className="p-1.5 text-slate-400 hover:text-purple-400 transition-colors text-lg">
                      {p.isActive ? <FiToggleRight className="text-emerald-400" /> : <FiToggleLeft />}
                    </button>
                  </div>
                </div>
              ))}
              {staffPagination.pages > 1 && (
                <div className="flex items-center justify-end gap-1 pt-3 flex-wrap">
                  <span className="text-xs text-slate-400 mr-2">Page {staffPagination.page} of {staffPagination.pages}</span>
                  <button type="button" onClick={() => loadStaff(Math.max(1, staffPagination.page - 1))} disabled={staffPagination.page <= 1}
                    className="w-8 h-8 rounded-lg text-sm font-medium bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800 disabled:opacity-40"
                    aria-label="Previous staff page">‹</button>
                  {Array.from({ length: staffPagination.pages }, (_, i) => (
                    <button type="button" key={i + 1} onClick={() => loadStaff(i + 1)}
                      className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${staffPagination.page === i + 1 ? 'bg-purple-600 text-white' : 'bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800'}`}>
                      {i + 1}
                    </button>
                  ))}
                  <button type="button" onClick={() => loadStaff(Math.min(staffPagination.pages, staffPagination.page + 1))} disabled={staffPagination.page >= staffPagination.pages}
                    className="w-8 h-8 rounded-lg text-sm font-medium bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800 disabled:opacity-40"
                    aria-label="Next staff page">›</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── PARTNERS TAB ── */}
      {tab === TAB_PARTNERS && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <h2 className="font-bold text-white tabular-nums">Delivery Partners ({partnersPagination.total || partners.length})</h2>
            <div className="flex gap-2">
              <button type="button" onClick={() => loadPartners(partnersPagination.page)} aria-label="Refresh partners list" className="p-2 text-slate-400 hover:text-purple-400 transition-colors"><FiRefreshCw /></button>
              <button type="button" onClick={() => setShowCreatePartner(true)}
                className="flex items-center gap-2 px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-sm font-bold transition-all">
                <FiPlus /> Add Partner
              </button>
            </div>
          </div>

          {/* Create Partner Modal */}
          {showCreatePartner && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
              <form onSubmit={handleCreatePartner} className="bg-navy-900 border border-navy-700 rounded-2xl w-full max-w-md p-6 space-y-4 my-auto">
                <h3 className="text-lg font-bold text-white">Add Delivery Partner</h3>
                {[
                  { label: 'Company Name *', key: 'name', required: true, placeholder: 'SpeedEx Logistics' },
                  { label: 'Contact Person', key: 'contactPerson', placeholder: 'Ravi Kumar' },
                  { label: 'Mobile', key: 'mobile', placeholder: '9876543210' },
                  { label: 'Email', key: 'email', placeholder: 'contact@partner.com' },
                  { label: 'Address', key: 'address', placeholder: 'Office address' },
                ].map(f => (
                  <div key={f.key}>
                    <label className="text-xs text-slate-400 mb-1 block">{f.label}</label>
                    <input required={f.required} value={partnerForm[f.key]} onChange={e => setPartnerForm(p => ({ ...p, [f.key]: e.target.value }))}
                      className="w-full bg-navy-800 border border-navy-600 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-purple-500" placeholder={f.placeholder} />
                  </div>
                ))}
                <div className="flex gap-2 pt-2">
                  <button type="button" onClick={() => setShowCreatePartner(false)} className="flex-1 py-2 rounded-xl border border-navy-600 text-slate-400 hover:bg-navy-800 text-sm font-semibold transition-all">Cancel</button>
                  <button type="submit" disabled={partnerSubmitting} className="flex-1 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-sm font-bold disabled:opacity-50 transition-all">
                    {partnerSubmitting ? 'Creating...' : 'Create Partner'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Partners list */}
          {partnersLoading ? (
            <CardListSkeleton count={4} />
          ) : partners.length === 0 ? (
            <EmptyState
              icon={<FiTruck />}
              title="No delivery partners yet"
              description="Add external courier or logistics organizations for third-party deliveries."
              action={{ label: 'Add Partner', onClick: () => setShowCreatePartner(true), icon: <FiPlus /> }}
            />
          ) : (
            <div className="space-y-2">
              {partners.map(p => (
                <div key={p._id} className="bg-navy-900 border border-navy-800 rounded-xl p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-white text-sm">{p.name}</p>
                    {p.contactPerson && <p className="text-xs text-slate-400">{p.contactPerson}</p>}
                    {p.mobile && <p className="text-xs text-slate-500">{p.mobile}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2 py-0.5 rounded-lg text-xs font-semibold min-w-[66px] text-center ${p.isActive ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                      {p.isActive ? 'Active' : 'Inactive'}
                    </span>
                    <button type="button" onClick={() => togglePartnerActive(p)}
                      aria-label={`${p.isActive ? 'Deactivate' : 'Activate'} ${p.name}`}
                      aria-pressed={Boolean(p.isActive)}
                      className="p-1.5 text-slate-400 hover:text-purple-400 transition-colors text-lg">
                      {p.isActive ? <FiToggleRight className="text-emerald-400" /> : <FiToggleLeft />}
                    </button>
                  </div>
                </div>
              ))}
              {partnersPagination.pages > 1 && (
                <div className="flex items-center justify-end gap-1 pt-3 flex-wrap">
                  <span className="text-xs text-slate-400 mr-2">Page {partnersPagination.page} of {partnersPagination.pages}</span>
                  <button type="button" onClick={() => loadPartners(Math.max(1, partnersPagination.page - 1))} disabled={partnersPagination.page <= 1}
                    className="w-8 h-8 rounded-lg text-sm font-medium bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800 disabled:opacity-40"
                    aria-label="Previous partners page">‹</button>
                  {Array.from({ length: partnersPagination.pages }, (_, i) => (
                    <button type="button" key={i + 1} onClick={() => loadPartners(i + 1)}
                      className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${partnersPagination.page === i + 1 ? 'bg-purple-600 text-white' : 'bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800'}`}>
                      {i + 1}
                    </button>
                  ))}
                  <button type="button" onClick={() => loadPartners(Math.min(partnersPagination.pages, partnersPagination.page + 1))} disabled={partnersPagination.page >= partnersPagination.pages}
                    className="w-8 h-8 rounded-lg text-sm font-medium bg-navy-900 border border-navy-700 text-slate-300 hover:bg-navy-800 disabled:opacity-40"
                    aria-label="Next partners page">›</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
