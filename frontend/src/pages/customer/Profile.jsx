import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { updateProfile, changePassword, checkServiceability, deleteAccount } from '../../services/api';
import GoogleSignInButton from '../../components/GoogleSignInButton';
import toast from 'react-hot-toast';
import { FiMapPin, FiLock, FiSave, FiCrosshair, FiNavigation, FiCheckCircle, FiXCircle, FiAlertTriangle, FiTrash2 } from 'react-icons/fi';

export default function Profile() {
  const { user, updateUser, logout } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: user?.name || '', email: user?.email || '',
    whatsappConsent: Boolean(user?.whatsappConsent),
    whatsappNumber: user?.whatsappNumber || user?.mobile || '',
    address: {
      street: user?.address?.street || '', area: user?.address?.area || '',
      city: user?.address?.city || '', pincode: user?.address?.pincode || '',
      lat: user?.address?.lat || null, lng: user?.address?.lng || null
    }
  });
  const [passForm, setPassForm] = useState({ currentPassword: '', newPassword: '' });
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('profile');
  const [locating, setLocating] = useState(false);
  const [serviceInfo, setServiceInfo] = useState(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [locationStatus, setLocationStatus] = useState(
    user?.address?.lat ? `Location set (${user?.distanceFromShop || 0} KM from shop)` : ''
  );

  const detectLocation = () => {
    setLocating(true);
    setLocationStatus('Detecting your location...');
    setServiceInfo(null);
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by your browser');
      setLocating(false);
      setLocationStatus('Not supported');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        setForm(prev => ({ ...prev, address: { ...prev.address, lat, lng } }));
        setLocationStatus('Checking delivery serviceability...');

        try {
          const { data } = await checkServiceability(lat, lng);
          setServiceInfo(data.data);
          if (data.data.serviceable) {
            setLocationStatus(`✓ Within service area (${data.data.distance} KM)`);
            toast.success(`You are ${data.data.distance} KM from Ganesh Trades. Delivery available!`);
          } else {
            setLocationStatus(`✗ Outside service area (${data.data.distance} KM)`);
            toast.error(data.data.message);
          }
        } catch {
          setLocationStatus('Location acquired');
        }
        setLocating(false);
      },
      () => {
        setLocating(false);
        setLocationStatus('Failed to detect');
        toast.error('Failed to get location. Please allow location access.');
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  };

  const handleProfile = async (e) => {
    e.preventDefault();
    if (serviceInfo && !serviceInfo.serviceable) {
      toast.error('Cannot update address — location is outside the delivery area.');
      return;
    }
    setLoading(true);
    try {
      const { data } = await updateProfile(form);
      updateUser(data.user);
      toast.success('Profile updated!');
    } catch (err) { toast.error(err.response?.data?.message || 'Failed'); }
    finally { setLoading(false); }
  };

  const handlePassword = async (e) => {
    e.preventDefault();
    try {
      await changePassword(passForm);
      toast.success('Password changed!');
      setPassForm({ currentPassword: '', newPassword: '' });
    } catch (err) { toast.error(err.response?.data?.message || 'Failed'); }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== 'DELETE') return;
    setDeleting(true);
    try {
      await deleteAccount();
      toast.success('Your account has been deleted.');
      await logout();
      navigate('/');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete account');
    } finally {
      setDeleting(false);
    }
  };

  const TYPE_LABELS = { public: '👤 Public Customer', hotel: '🏨 Hotel Customer', pg_hostel: '🏠 PG/Hostel' };
  const isOutOfRange = serviceInfo && !serviceInfo.serviceable;

  return (
    <div className="max-w-2xl mx-auto animate-fadeIn">
      <h1 className="text-2xl font-bold text-white mb-6">My Profile</h1>

      {/* User Card */}
      <div className="bg-gradient-to-r from-navy-850 via-navy-900 to-navy-950 border border-mint-500/30 rounded-2xl p-6 text-white mb-6 shadow-xl relative overflow-hidden">
        <div className="absolute -top-10 -right-10 w-40 h-40 bg-mint-500/10 rounded-full blur-2xl pointer-events-none" />
        <div className="flex items-center gap-4 relative z-10">
          <div className="w-16 h-16 bg-mint-500 text-navy-950 rounded-2xl flex items-center justify-center text-2xl font-extrabold shadow-lg shadow-mint-500/20">{user?.name?.[0]}</div>
          <div>
            <h2 className="text-xl font-bold text-white">{user?.name}</h2>
            <p className="text-mint-300 text-sm">📱 {user?.mobile}</p>
            <span className="inline-block mt-1 px-3 py-0.5 bg-mint-500/10 border border-mint-500/30 text-mint-300 rounded-full text-xs font-semibold">{TYPE_LABELS[user?.customerType]}</span>
          </div>
        </div>
        <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center relative z-10">
          <div className="bg-navy-950/60 border border-navy-800 rounded-xl p-3"><p className="text-xl font-bold text-white">{user?.totalOrders || 0}</p><p className="text-xs text-slate-400">Orders</p></div>
          <div className="bg-navy-950/60 border border-navy-800 rounded-xl p-3"><p className="text-xl font-bold text-mint-400">₹{user?.totalSpent || 0}</p><p className="text-xs text-slate-400">Spent</p></div>
          <div className="bg-navy-950/60 border border-navy-800 rounded-xl p-3"><p className="text-xl font-bold text-amber-300">₹{user?.pendingAmount || 0}</p><p className="text-xs text-slate-400">Pending</p></div>
          <div className="bg-navy-950/60 border border-navy-800 rounded-xl p-3">
            <p className="text-xl font-bold text-slate-200">{user?.distanceFromShop || '—'}</p>
            <p className="text-xs text-slate-400">KM Away</p>
          </div>
        </div>
      </div>

      {/* Khata Account Status Card */}
      <div className={`rounded-2xl border p-4 mb-6 ${
        user?.khataLocked
          ? 'bg-rose-950/30 border-rose-500/40'
          : 'bg-navy-900 border-navy-800'
      }`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-white">📖 Khata (Credit) Account Status</span>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                user?.khataLocked
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  : 'bg-mint-500/20 text-mint-300 border border-mint-500/40'
              }`}>
                {user?.khataLocked ? '🔒 Locked' : '🔓 Unlocked'}
              </span>
            </div>
            {user?.khataLocked ? (
              <p className="text-xs text-rose-300 mt-1">
                Credit orders are paused.{user?.khataLockReason ? ` Reason: ${user.khataLockReason}.` : ''} You can still view past invoices and order via UPI/Card or COD.
              </p>
            ) : (
              <p className="text-xs text-slate-400 mt-1">
                {Number(user?.creditLimit) > 0
                  ? `Credit Limit: ₹${Number(user.creditLimit).toLocaleString('en-IN')} · Used: ₹${Number(user.creditBalance || 0).toLocaleString('en-IN')} · Available: ₹${Math.max(0, Number(user.creditLimit || 0) - Number(user.creditBalance || 0)).toLocaleString('en-IN')}`
                  : 'Khata credit facility is not enabled yet. Contact admin to request a credit limit.'}
              </p>
            )}
          </div>
          <div className="text-right text-xs text-slate-300">
            <p className="text-slate-400">Khata Balance</p>
            <p className="text-base font-bold text-amber-300">₹{Number(user?.creditBalance || 0).toLocaleString('en-IN')}</p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-6">
        <button onClick={() => setTab('profile')} className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all ${tab === 'profile' ? 'bg-mint-500 text-navy-950 shadow-lg shadow-mint-500/20' : 'bg-navy-900 text-slate-300 border border-navy-800 hover:border-mint-500/30'}`}>Edit Profile</button>
        <button onClick={() => setTab('security')} className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all ${tab === 'security' ? 'bg-mint-500 text-navy-950 shadow-lg shadow-mint-500/20' : 'bg-navy-900 text-slate-300 border border-navy-800 hover:border-mint-500/30'}`}>Security & Accounts</button>
      </div>

      {tab === 'profile' ? (
        <form onSubmit={handleProfile} className="bg-navy-900 rounded-2xl border border-navy-800 p-5 sm:p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-300 mb-1">Name</label>
            <input type="text" value={form.name} onChange={e => setForm({...form, name: e.target.value})}
              className="w-full px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-300 mb-1">Email</label>
            <input type="email" value={form.email} onChange={e => setForm({...form, email: e.target.value})}
              className="w-full px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500" />
          </div>
          <div className="p-3.5 bg-navy-950 border border-navy-800 rounded-xl space-y-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(form.whatsappConsent)}
                onChange={e => setForm({ ...form, whatsappConsent: e.target.checked })}
                className="mt-0.5 rounded border-navy-600 text-mint-500 focus:ring-mint-500"
              />
              <div>
                <span className="text-sm font-semibold text-slate-200 block">WhatsApp Notifications Opt-In</span>
                <span className="text-xs text-slate-400">Receive product request approvals and Khata account updates via official WhatsApp Business messages.</span>
              </div>
            </label>
            {form.whatsappConsent && (
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">WhatsApp Mobile Number (10 digits)</label>
                <input
                  type="tel"
                  value={form.whatsappNumber}
                  onChange={e => setForm({ ...form, whatsappNumber: e.target.value })}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 bg-navy-900 border border-navy-700 text-slate-100 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input type="text" value={form.address.street} onChange={e => setForm({...form, address: {...form.address, street: e.target.value}})}
              className="px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" placeholder="Street" />
            <input type="text" value={form.address.area} onChange={e => setForm({...form, address: {...form.address, area: e.target.value}})}
              className="px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" placeholder="Area" />
            <input type="text" value={form.address.city} onChange={e => setForm({...form, address: {...form.address, city: e.target.value}})}
              className="px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" placeholder="City" />
            <input type="text" value={form.address.pincode} onChange={e => setForm({...form, address: {...form.address, pincode: e.target.value}})}
              className="px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" placeholder="Pincode" />
          </div>

          {/* Location Detection */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-navy-950 p-3 rounded-xl border border-navy-800">
              <div className="flex items-center gap-2 min-w-0">
                <FiMapPin className="text-mint-400 shrink-0" />
                <span className="text-sm text-slate-300 truncate">{locationStatus || 'Update your location'}</span>
              </div>
              <button type="button" onClick={detectLocation} disabled={locating}
                className="min-w-[130px] flex items-center justify-center gap-1 px-3 py-1.5 bg-mint-500 hover:bg-mint-400 rounded-lg text-xs text-navy-950 font-bold transition-colors disabled:opacity-50 shrink-0">
                <FiCrosshair className={locating ? 'animate-spin' : ''} /> {locating ? 'Detecting...' : 'Update Location'}
              </button>
            </div>

            {/* Serviceability Result */}
            {serviceInfo && (
              <div className={`p-3 rounded-xl border ${serviceInfo.serviceable
                ? 'bg-mint-500/10 border-mint-500/30'
                : 'bg-rose-500/10 border-rose-500/30'
              }`}>
                <div className="flex items-start gap-2">
                  {serviceInfo.serviceable ? (
                    <FiCheckCircle className="text-mint-400 mt-0.5 flex-shrink-0" />
                  ) : (
                    <FiXCircle className="text-rose-400 mt-0.5 flex-shrink-0" />
                  )}
                  <div className="flex-1">
                    <p className={`text-sm font-medium ${serviceInfo.serviceable ? 'text-mint-300' : 'text-rose-300'}`}>
                      {serviceInfo.serviceable ? 'Delivery Available' : 'Outside Service Area'}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">{serviceInfo.message}</p>
                    <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-400">
                      <span className="flex items-center gap-1"><FiNavigation className="w-3 h-3 text-mint-400" /> {serviceInfo.distance} KM</span>
                      <span>•</span>
                      <span>Radius: {serviceInfo.radius} KM</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button type="submit" disabled={loading || isOutOfRange}
            className={`w-full py-3 rounded-xl font-bold flex items-center justify-center gap-2 transition-all ${
              isOutOfRange
                ? 'bg-rose-500 text-white cursor-not-allowed opacity-60'
                : 'bg-mint-500 text-navy-950 hover:bg-mint-400 shadow-lg shadow-mint-500/20'
            }`}>
            <FiSave /> {loading ? 'Saving...' : isOutOfRange ? 'Cannot Save — Outside Service Area' : 'Save Changes'}
          </button>
        </form>
      ) : (
        <div className="space-y-6">
          {/* Google Account Linking Card */}
          <div className="bg-navy-900 rounded-2xl border border-navy-800 p-6 space-y-4">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <span>Google Account Link</span>
            </h3>
            
            {user?.googleId ? (
              <div className="p-4 bg-navy-950 border border-mint-500/40 rounded-xl flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-2xl">✅</span>
                  <div>
                    <p className="text-sm font-bold text-white">Google Account Linked</p>
                    <p className="text-xs text-mint-300">{user?.email || 'Verified Google Sign-In'}</p>
                  </div>
                </div>
                <span className="text-xs bg-mint-500/20 text-mint-300 border border-mint-500/30 px-3 py-1 rounded-full font-semibold">Active</span>
              </div>
            ) : (
              <div className="p-4 bg-navy-950 border border-navy-700 rounded-xl space-y-3">
                <p className="text-xs text-slate-400">
                  Connect your Google account for secure one-click sign-in without SMS OTP or passwords.
                </p>
                <div className="max-w-md mx-auto">
                  <GoogleSignInButton 
                    text="Link Google Account" 
                    mode="link"
                    onSuccess={(data) => {
                      updateUser(data.user);
                      toast.success('Google account successfully linked!');
                    }} 
                  />
                </div>
              </div>
            )}
          </div>

          {/* Change Password Form */}
          <form onSubmit={handlePassword} className="bg-navy-900 rounded-2xl border border-navy-800 p-6 space-y-4">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <FiLock className="text-mint-400" />
              <span>Change Password</span>
            </h3>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1">Current Password</label>
              <input type="password" value={passForm.currentPassword} onChange={e => setPassForm({...passForm, currentPassword: e.target.value})}
                className="w-full px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500" required />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1">New Password</label>
              <input type="password" value={passForm.newPassword} onChange={e => setPassForm({...passForm, newPassword: e.target.value})}
                className="w-full px-4 py-3 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500" required minLength={8} />
              {passForm.newPassword && (
                <div className="mt-1.5 space-y-1">
                  <div className="flex gap-1">
                    {[
                      passForm.newPassword.length >= 8,
                      /[A-Z]/.test(passForm.newPassword),
                      /[a-z]/.test(passForm.newPassword),
                      /[0-9]/.test(passForm.newPassword),
                      /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(passForm.newPassword)
                    ].map((passed, idx) => (
                      <div key={idx} className={`h-1 flex-1 rounded-full transition-all ${passed ? 'bg-mint-400' : 'bg-navy-800'}`} />
                    ))}
                  </div>
                  <p className="text-[10px] text-slate-400">
                    Use 8+ chars with uppercase, lowercase, number & special symbol
                  </p>
                </div>
              )}
            </div>
            <button type="submit" className="w-full py-3 bg-mint-500 text-navy-950 rounded-xl font-bold hover:bg-mint-400 flex items-center justify-center gap-2 shadow-lg shadow-mint-500/20 cursor-pointer">
              <FiLock /> Change Password
            </button>
          </form>

          <div className="bg-navy-900 rounded-2xl border border-rose-500/30 p-6 space-y-4">
            <h3 className="text-base font-bold text-rose-400 flex items-center gap-2">
              <FiAlertTriangle />
              <span>Danger Zone</span>
            </h3>
            <p className="text-xs text-slate-400">
              Deleting your account permanently removes your name, mobile number, email, Google link,
              password and address, and signs you out on all devices. Order and invoice records are
              retained only as required by tax and accounting laws. Pending dues and active orders must be
              cleared first.
            </p>
            {!showDeleteConfirm ? (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="w-full py-3 rounded-xl font-bold border-2 border-rose-500/50 text-rose-400 hover:bg-rose-500/10 flex items-center justify-center gap-2 transition-colors"
              >
                <FiTrash2 /> Delete My Account
              </button>
            ) : (
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-slate-300">
                  Type DELETE to confirm
                </label>
                <input
                  type="text"
                  value={deleteConfirmText}
                  onChange={e => setDeleteConfirmText(e.target.value)}
                  className="w-full px-4 py-3 bg-navy-950 border border-rose-500/40 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
                  placeholder="DELETE"
                  autoFocus
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteAccount}
                    disabled={deleteConfirmText !== 'DELETE' || deleting}
                    className="flex-1 py-3 rounded-xl font-bold bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors"
                  >
                    <FiTrash2 /> {deleting ? 'Deleting...' : 'Permanently Delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(''); }}
                    disabled={deleting}
                    className="px-4 py-3 rounded-xl font-bold border border-navy-700 text-slate-300 hover:bg-navy-800 transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
