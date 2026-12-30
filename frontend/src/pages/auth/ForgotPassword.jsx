import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { forgotPassword, resetPassword, verifyOtp } from '../../services/api';
import TurnstileWidget from '../../components/common/TurnstileWidget';
import toast from 'react-hot-toast';
import { FiPhone, FiKey, FiLock, FiArrowLeft, FiEye, FiEyeOff, FiCheck, FiX } from 'react-icons/fi';

export default function ForgotPassword() {
  const [step, setStep] = useState(1); // 1: mobile, 2: otp, 3: new password
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [resetSignal, setResetSignal] = useState(0);
  const navigate = useNavigate();

  const turnstileActive = Boolean((import.meta.env?.VITE_TURNSTILE_SITE_KEY || '').trim());

  useEffect(() => {
    let timer;
    if (countdown > 0) timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  // Password strength checks
  const checks = [
    { label: 'At least 8 characters', pass: password.length >= 8 },
    { label: 'One uppercase letter', pass: /[A-Z]/.test(password) },
    { label: 'One lowercase letter', pass: /[a-z]/.test(password) },
    { label: 'One number', pass: /[0-9]/.test(password) },
    { label: 'One special character', pass: /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password) },
  ];
  const passedCount = checks.filter(c => c.pass).length;
  const strength = passedCount >= 5 ? 'strong' : passedCount >= 3 ? 'medium' : 'weak';
  const strengthColor = { weak: 'bg-red-500', medium: 'bg-amber-500', strong: 'bg-green-500' };

  const handleSendOtp = async () => {
    if (!/^[6-9]\d{9}$/.test(mobile)) return toast.error('Enter valid 10-digit mobile');
    if (turnstileActive && !turnstileToken) return toast.error('Please complete the security check');
    setLoading(true);
    try {
      await forgotPassword({ mobile, ...(turnstileToken ? { turnstileToken } : {}) });
      setStep(2);
      setCountdown(60);
      toast.success('OTP sent to your mobile');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed');
      setResetSignal((n) => n + 1);
    } finally { setLoading(false); }
  };

  const handleVerifyOtp = async () => {
    if (!otp || otp.length < 6) return toast.error('Enter 6-digit OTP');
    setLoading(true);
    try {
      await verifyOtp({ mobile, otp, purpose: 'password_reset' });
      setStep(3);
      toast.success('OTP verified');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (password !== confirmPassword) return toast.error('Passwords do not match');
    if (strength === 'weak') return toast.error('Password is too weak');
    setLoading(true);
    try {
      await resetPassword({ mobile, otp, newPassword: password });
      toast.success('Password reset successfully!');
      navigate('/login');
    } catch (err) { toast.error(err.response?.data?.message || 'Failed to reset'); }
    finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-100 dark:from-navy-950 dark:via-navy-900 dark:to-navy-950 flex items-center justify-center px-4 relative overflow-hidden">
      <div className="absolute -top-32 -left-32 w-96 h-96 bg-mint-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-mint-500/5 dark:bg-navy-800/30 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md gt-page-transition relative z-10 my-8">
        <div className="text-center mb-8">
          <div className="w-20 h-20 bg-white/95 dark:bg-navy-900/90 backdrop-blur-xl rounded-2xl flex items-center justify-center mx-auto mb-4 border border-mint-500/30 shadow-xl shadow-mint-500/5">
            <FiLock className="text-3xl text-mint-600 dark:text-mint-400" />
          </div>
          <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">Reset Password</h1>
          <p className="text-mint-600 dark:text-mint-300 mt-2 text-sm font-medium">
            {step === 1 && 'Enter your mobile number'}
            {step === 2 && 'Verify your identity'}
            {step === 3 && 'Create a strong new password'}
          </p>
        </div>

        {/* Progress Steps */}
        <div className="flex items-center justify-center gap-2 mb-6">
          {[1, 2, 3].map(s => (
            <div key={s} className={`flex items-center gap-2`}>
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold transition-all ${step >= s ? 'bg-mint-500 text-white shadow-md shadow-mint-500/20' : 'bg-slate-100 dark:bg-navy-950 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-navy-800'}`}>
                {step > s ? <FiCheck /> : s}
              </div>
              {s < 3 && <div className={`w-8 h-0.5 ${step > s ? 'bg-mint-500' : 'bg-slate-300 dark:bg-navy-800'}`} />}
            </div>
          ))}
        </div>

        <div className="bg-white/95 dark:bg-navy-900/90 backdrop-blur-xl rounded-3xl p-8 border border-slate-200 dark:border-navy-700/80 shadow-2xl space-y-5">
          {step === 1 && (
            <div className="space-y-4 animate-fadeIn">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Mobile Number</label>
                <div className="relative">
                  <FiPhone className="absolute left-4 top-1/2 -translate-y-1/2 text-mint-600 dark:text-mint-400" />
                  <input type="tel" value={mobile} onChange={e => setMobile(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white dark:bg-navy-950 border border-slate-300 dark:border-navy-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 transition-all"
                    placeholder="10-digit mobile" maxLength={10} />
                </div>
              </div>
              <TurnstileWidget onVerify={setTurnstileToken} resetSignal={resetSignal} />
              <button onClick={handleSendOtp} disabled={loading}
                className="w-full py-3 bg-mint-500 hover:bg-mint-600 dark:hover:bg-mint-400 text-white rounded-xl font-extrabold transition-all shadow-lg shadow-mint-500/20 disabled:opacity-50 cursor-pointer">
                {loading ? 'Sending...' : 'Send OTP'}
              </button>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4 animate-fadeIn">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Enter OTP sent to {mobile}</label>
                <div className="relative">
                  <FiKey className="absolute left-4 top-1/2 -translate-y-1/2 text-mint-600 dark:text-mint-400" />
                  <input type="text" value={otp} onChange={e => setOtp(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white dark:bg-navy-950 border border-slate-300 dark:border-navy-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 transition-all tracking-widest text-lg text-center"
                    placeholder="------" maxLength={6} />
                </div>
                <div className="text-right mt-2">
                  <button type="button" onClick={handleSendOtp} disabled={countdown > 0}
                    className="text-xs font-medium text-mint-600 dark:text-mint-400 hover:text-mint-700 dark:hover:text-mint-300 disabled:opacity-50 cursor-pointer">
                    {countdown > 0 ? `Resend in ${countdown}s` : 'Resend OTP'}
                  </button>
                </div>
              </div>
              <button onClick={handleVerifyOtp} disabled={loading}
                className="w-full py-3 bg-mint-500 hover:bg-mint-600 dark:hover:bg-mint-400 text-white rounded-xl font-extrabold transition-all shadow-lg shadow-mint-500/20 disabled:opacity-50 cursor-pointer">
                {loading ? 'Verifying...' : 'Verify OTP'}
              </button>
            </div>
          )}

          {step === 3 && (
            <form onSubmit={handleResetPassword} className="space-y-4 animate-fadeIn">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">New Password</label>
                <div className="relative">
                  <FiLock className="absolute left-4 top-1/2 -translate-y-1/2 text-mint-600 dark:text-mint-400" />
                  <input type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                    className="w-full pl-11 pr-12 py-3 bg-white dark:bg-navy-950 border border-slate-300 dark:border-navy-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 transition-all"
                    placeholder="New password" required minLength={8} />
                  <button type="button" onClick={() => setShowPass(!showPass)} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-mint-600 dark:hover:text-mint-400 cursor-pointer">
                    {showPass ? <FiEyeOff /> : <FiEye />}
                  </button>
                </div>

                {/* Strength Indicator */}
                {password && (
                  <div className="mt-3 space-y-2">
                    <div className="flex gap-1">
                      {[1, 2, 3, 4, 5].map(i => (
                        <div key={i} className={`h-1 flex-1 rounded-full transition-all ${i <= passedCount ? strengthColor[strength] : 'bg-slate-200 dark:bg-navy-950'}`} />
                      ))}
                    </div>
                    <p className={`text-xs font-medium ${strength === 'strong' ? 'text-mint-600 dark:text-mint-400' : strength === 'medium' ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      Password strength: {strength}
                    </p>
                    <div className="space-y-1">
                      {checks.map((c, i) => (
                        <div key={i} className="flex items-center gap-2 text-xs">
                          {c.pass ? <FiCheck className="text-mint-600 dark:text-mint-400 w-3 h-3" /> : <FiX className="text-rose-600 dark:text-rose-400 w-3 h-3" />}
                          <span className={c.pass ? 'text-mint-700 dark:text-mint-300 font-medium' : 'text-slate-600 dark:text-slate-400'}>{c.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Confirm Password</label>
                <div className="relative">
                  <FiLock className="absolute left-4 top-1/2 -translate-y-1/2 text-mint-600 dark:text-mint-400" />
                  <input type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)}
                    className="w-full pl-11 pr-4 py-3 bg-white dark:bg-navy-950 border border-slate-300 dark:border-navy-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-mint-500 transition-all"
                    placeholder="Confirm password" required />
                </div>
                {confirmPassword && confirmPassword !== password && (
                  <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">Passwords do not match</p>
                )}
              </div>

              <button type="submit" disabled={loading || strength === 'weak'}
                className="w-full py-3 bg-mint-500 hover:bg-mint-600 dark:hover:bg-mint-400 text-white rounded-xl font-extrabold transition-all shadow-lg shadow-mint-500/20 disabled:opacity-50 cursor-pointer">
                {loading ? 'Resetting...' : 'Reset Password'}
              </button>
            </form>
          )}

          <p className="text-center text-slate-600 dark:text-slate-400 text-sm pt-2">
            <Link to="/login" className="text-mint-600 dark:text-mint-400 font-bold hover:underline flex items-center justify-center gap-1">
              <FiArrowLeft className="w-3 h-3" /> Back to Login
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
