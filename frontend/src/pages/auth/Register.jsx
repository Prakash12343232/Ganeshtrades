import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { register, checkServiceability, sendOtp, verifyOtp } from '../../services/api';
import GoogleSignInButton from '../../components/GoogleSignInButton';
import TurnstileWidget from '../../components/common/TurnstileWidget';
import toast from 'react-hot-toast';
import { FiUser, FiPhone, FiMail, FiLock, FiMapPin, FiCrosshair, FiCheckCircle, FiXCircle, FiKey } from 'react-icons/fi';

export default function Register() {
  const [form, setForm] = useState({ name: '', mobile: '', email: '', password: '', customerType: 'public', address: { street: '', area: '', city: '', pincode: '', lat: null, lng: null }, otp: '' });
  const [locating, setLocating] = useState(false);
  const [locationStatus, setLocationStatus] = useState('');
  const [serviceInfo, setServiceInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [resetSignal, setResetSignal] = useState(0);

  const turnstileActive = Boolean((import.meta.env?.VITE_TURNSTILE_SITE_KEY || '').trim());

  const { loginUser } = useAuth();
  const navigate = useNavigate();

  const handleGoogleSuccess = (data) => {
    loginUser(data.user, data.token);
    toast.success(`Welcome to Ganesh Trades, ${data.user.name || 'valued customer'}!`);
    navigate('/');
  };

  useEffect(() => {
    let timer;
    if (countdown > 0) {
      timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    }
    return () => clearTimeout(timer);
  }, [countdown]);

  const handleSendOtp = async () => {
    if (!/^[6-9]\d{9}$/.test(form.mobile)) {
      toast.error('Please enter a valid 10-digit mobile number');
      return;
    }
    if (turnstileActive && !turnstileToken) {
      toast.error('Please complete the security verification check');
      return;
    }
    setLoading(true);
    try {
      await sendOtp({
        mobile: form.mobile,
        purpose: 'register',
        ...(turnstileToken ? { turnstileToken } : {})
      });
      setOtpSent(true);
      setCountdown(60);
      setResetSignal((n) => n + 1);
      toast.success('OTP sent to your mobile number');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to send OTP');
      setResetSignal((n) => n + 1);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!agreed) {
      toast.error('Please accept the Terms of Service and Privacy Policy.');
      return;
    }
    if (!form.address.lat || !form.address.lng) {
      toast.error('Please detect your location first to verify delivery radius.');
      return;
    }
    if (serviceInfo && !serviceInfo.serviceable) {
      toast.error(serviceInfo.message);
      return;
    }
    
    if (!otpSent) {
      await handleSendOtp();
      return;
    }

    if (!form.otp || form.otp.length < 6) {
      toast.error('Please enter the 6-digit OTP');
      return;
    }

    setLoading(true);
    try {
      // 1. Verify OTP first
      await verifyOtp({ mobile: form.mobile, otp: form.otp, purpose: 'register' });
      
      // 2. Register User
      const { data } = await register({
        name: form.name,
        mobile: form.mobile,
        email: form.email,
        password: form.password,
        customerType: form.customerType,
        address: form.address
      });
      
      loginUser(data.user, data.token);
      toast.success('Registration successful!');
      navigate('/');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Verification or Registration failed');
    } finally { 
      setLoading(false); 
    }
  };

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
            toast.success(`Location verified! You are ${data.data.distance} KM from Ganesh Trades.`);
          } else {
            setLocationStatus(`✗ Outside service area (${data.data.distance} KM)`);
            toast.error(data.data.message);
          }
        } catch {
          setLocationStatus('Location acquired ✓');
          toast.success('Location acquired');
        }
        setLocating(false);
      },
      () => {
        setLocating(false);
        setLocationStatus('Failed to detect location');
        toast.error('Failed to get location. Please allow location access.');
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  };

  const updateField = (field, value) => setForm(prev => ({ ...prev, [field]: value }));
  const updateAddress = (field, value) => setForm(prev => ({ ...prev, address: { ...prev.address, [field]: value } }));

  const isOutOfRange = serviceInfo && !serviceInfo.serviceable;

  return (
    <div className="min-h-screen bg-gradient-to-br from-navy-950 via-navy-900 to-navy-950 flex items-center justify-center px-4 py-8 relative overflow-hidden">
      <div className="absolute -top-32 -left-32 w-96 h-96 bg-mint-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-navy-800/30 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-lg gt-page-transition relative z-10 mt-10">
        <div className="text-center mb-6">
          <img
            src="/logo.png"
            alt="Ganesh Trades Logo"
            width={80}
            height={80}
            className="w-20 h-20 object-contain mx-auto mb-3 drop-shadow-[0_10px_25px_rgba(52,211,153,0.3)] hover:scale-105 transition-transform"
          />
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">Create Account</h1>
          <p className="text-mint-600 dark:text-mint-300 mt-1 text-sm font-medium">Join Ganesh Trades</p>
        </div>

        <div className="bg-navy-900/90 backdrop-blur-xl rounded-3xl p-6 border border-navy-700/80 space-y-4 shadow-2xl relative overflow-hidden">
          
          {/* Quick Sign-Up: Continue with Google */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 text-center">
              Quick Sign-Up
            </label>
            <GoogleSignInButton onSuccess={handleGoogleSuccess} text="Sign up with Google" />
            <p className="text-[11px] text-center text-slate-600 dark:text-slate-400">
              By continuing with Google, you agree to our{' '}
              <Link to="/terms" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">Terms of Service</Link> and{' '}
              <Link to="/privacy-policy" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">Privacy Policy</Link>.
            </p>
          </div>

          {/* Divider */}
          <div className="relative my-2">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-navy-700/80"></div>
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-navy-900 px-3 text-slate-600 dark:text-slate-300 font-medium">Or register with mobile &amp; password</span>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Full Name</label>
              <div className="relative">
                <FiUser className="absolute left-3 top-1/2 -translate-y-1/2 text-mint-400 text-sm" />
                <input type="text" value={form.name} onChange={e => updateField('name', e.target.value)} disabled={otpSent}
                  className="w-full pl-9 pr-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm disabled:opacity-50" placeholder="Your name" required />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Mobile</label>
              <div className="relative">
                <FiPhone className="absolute left-3 top-1/2 -translate-y-1/2 text-mint-400 text-sm" />
                <input type="tel" value={form.mobile} onChange={e => updateField('mobile', e.target.value)} disabled={otpSent}
                  className="w-full pl-9 pr-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm disabled:opacity-50" placeholder="10-digit mobile" required maxLength={10} />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Email (Optional)</label>
              <div className="relative">
                <FiMail className="absolute left-3 top-1/2 -translate-y-1/2 text-mint-400 text-sm" />
                <input type="email" value={form.email} onChange={e => updateField('email', e.target.value)} disabled={otpSent}
                  className="w-full pl-9 pr-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm disabled:opacity-50" placeholder="Email" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
              <div className="relative">
                <FiLock className="absolute left-3 top-1/2 -translate-y-1/2 text-mint-400 text-sm" />
                <input type="password" value={form.password} onChange={e => updateField('password', e.target.value)} disabled={otpSent}
                  className="w-full pl-9 pr-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm disabled:opacity-50" placeholder="Min 8 chars" required minLength={8} />
              </div>
              {form.password && (
                <div className="mt-1.5 space-y-1">
                  <div className="flex gap-1">
                    {[
                      form.password.length >= 8,
                      /[A-Z]/.test(form.password),
                      /[a-z]/.test(form.password),
                      /[0-9]/.test(form.password),
                      /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(form.password)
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
          </div>

          <div className={`transition-all duration-300 ${otpSent ? 'opacity-50 pointer-events-none hidden' : 'block'}`}>
            <label className="block text-xs font-medium text-slate-300 mb-1">Customer Type</label>
            <select value={form.customerType} onChange={e => updateField('customerType', e.target.value)}
              className="w-full px-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm">
              <option value="public" className="bg-navy-950 text-slate-100">Public Customer</option>
              <option value="hotel" className="bg-navy-950 text-slate-100">Hotel Customer</option>
              <option value="pg_hostel" className="bg-navy-950 text-slate-100">PG / Hostel</option>
            </select>
          </div>

          <div className={`transition-all duration-300 ${otpSent ? 'opacity-50 pointer-events-none hidden' : 'block'}`}>
            <label className="block text-xs font-medium text-slate-300 mb-1">Address</label>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <input type="text" value={form.address.street} onChange={e => updateAddress('street', e.target.value)}
                className="px-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm" placeholder="Street" />
              <input type="text" value={form.address.area} onChange={e => updateAddress('area', e.target.value)}
                className="px-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm" placeholder="Area" />
              <input type="text" value={form.address.city} onChange={e => updateAddress('city', e.target.value)}
                className="px-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm" placeholder="City" />
              <input type="text" value={form.address.pincode} onChange={e => updateAddress('pincode', e.target.value)}
                className="px-3 py-2.5 bg-navy-950 border border-navy-700 text-slate-100 placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 text-sm" placeholder="Pincode" />
            </div>

            {/* Location Detection */}
            <div className="space-y-2">
              <div className="flex items-center justify-between bg-navy-950 p-3 rounded-xl border border-navy-800">
                <div className="flex items-center gap-2">
                  <FiMapPin className="text-mint-400" />
                  <span className="text-xs text-slate-300">{locationStatus || 'Delivery Radius Check Required'}</span>
                </div>
                <button type="button" onClick={detectLocation} disabled={locating}
                  className="flex items-center gap-1 px-3 py-1.5 bg-mint-500 hover:bg-mint-400 rounded-lg text-xs text-navy-950 font-bold transition-colors disabled:opacity-50 shadow-md">
                  <FiCrosshair className={locating ? 'animate-spin' : ''} /> {locating ? 'Detecting...' : 'Detect Location'}
                </button>
              </div>

              {serviceInfo && (
                <div className={`p-3 rounded-xl border ${serviceInfo.serviceable ? 'bg-mint-500/10 border-mint-500/30' : 'bg-rose-500/10 border-rose-500/30'} transition-all duration-300`}>
                  <div className="flex items-start gap-2">
                    {serviceInfo.serviceable ? <FiCheckCircle className="text-mint-400 mt-0.5 flex-shrink-0" /> : <FiXCircle className="text-rose-400 mt-0.5 flex-shrink-0" />}
                    <div className="flex-1">
                      <p className={`text-sm font-medium ${serviceInfo.serviceable ? 'text-mint-300' : 'text-rose-300'}`}>
                        {serviceInfo.serviceable ? 'Delivery Available!' : 'Outside Service Area'}
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5">{serviceInfo.message}</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* OTP Section (Visible after clicking Verify Mobile) */}
          {otpSent && (
            <div className="animate-fadeIn bg-navy-950 p-4 rounded-xl border border-mint-500/30 mt-4">
              <label className="block text-sm font-medium text-slate-200 mb-2 text-center">Enter the OTP sent to {form.mobile}</label>
              <div className="relative max-w-[200px] mx-auto">
                <FiKey className="absolute left-4 top-1/2 -translate-y-1/2 text-mint-400" />
                <input type="text" value={form.otp} onChange={e => updateField('otp', e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-navy-900 border border-mint-500/50 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-mint-500 focus:border-transparent transition-all tracking-widest text-xl text-center font-bold"
                  placeholder="------" required maxLength={6} />
              </div>
              <div className="text-center mt-3">
                <button type="button" onClick={handleSendOtp} disabled={countdown > 0}
                  className="text-xs font-medium text-mint-400 hover:text-mint-300 transition-colors disabled:opacity-50">
                  {countdown > 0 ? `Resend OTP in ${countdown}s` : 'Didn\'t receive? Resend OTP'}
                </button>
              </div>
            </div>
          )}

          <label className="flex items-start gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={agreed}
              onChange={e => setAgreed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-navy-700 bg-navy-950 text-mint-500 focus:ring-mint-500"
            />
            <span>
              I agree to the{' '}
              <Link to="/terms" className="text-mint-400 font-semibold hover:underline">Terms of Service</Link> and{' '}
              <Link to="/privacy-policy" className="text-mint-400 font-semibold hover:underline">Privacy Policy</Link>.
            </span>
          </label>

          {!otpSent && <TurnstileWidget onVerify={setTurnstileToken} resetSignal={resetSignal} />}

          <button type="submit" disabled={loading || isOutOfRange}
            className={`w-full py-3.5 rounded-xl font-extrabold transition-all shadow-lg text-sm mt-4 disabled:opacity-50 flex justify-center items-center gap-2 ${
              isOutOfRange
                ? 'bg-rose-500/50 text-rose-200 cursor-not-allowed'
                : 'bg-mint-500 text-navy-950 hover:bg-mint-400 shadow-mint-500/20'
            }`}>
            {loading ? <span className="animate-spin rounded-full h-4 w-4 border-t-2 border-navy-950"></span> : null}
            {isOutOfRange ? 'Outside Service Area' : otpSent ? 'Verify & Create Account' : 'Verify Mobile Number'}
          </button>

          <p className="text-center text-slate-400 text-sm mt-4">
            Already have an account? <Link to="/login" className="text-mint-400 font-bold hover:underline">Login</Link>
          </p>
        </form>
        </div>
      </div>
    </div>
  );
}
