import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { createProductRequest } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { FiX, FiSend, FiCheckCircle, FiLogIn } from 'react-icons/fi';

export default function ProductRequestModal({ isOpen, onClose, initialProductName = '', onSuccess }) {
  const { user } = useAuth() || {};
  const [form, setForm] = useState({
    productName: initialProductName,
    brand: '',
    packSize: '',
    quantityRequested: 1,
    unit: 'packet',
    expectedPrice: '',
    notes: '',
    whatsappConsent: Boolean(user?.whatsappConsent),
    contactMobile: user?.whatsappNumber || user?.mobile || ''
  });
  const [submitting, setSubmitting] = useState(false);
  const [submittedRequest, setSubmittedRequest] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setSubmittedRequest(null);
      setForm({
        productName: initialProductName || '',
        brand: '',
        packSize: '',
        quantityRequested: 1,
        unit: 'packet',
        expectedPrice: '',
        notes: '',
        whatsappConsent: Boolean(user?.whatsappConsent),
        contactMobile: user?.whatsappNumber || user?.mobile || ''
      });
    }
  }, [isOpen, initialProductName, user?._id, user?.whatsappConsent, user?.whatsappNumber, user?.mobile]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.productName.trim()) {
      toast.error('Please enter product name');
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        productName: form.productName.trim(),
        brand: form.brand.trim(),
        packSize: form.packSize.trim(),
        quantityRequested: Number(form.quantityRequested) || 1,
        unit: form.unit,
        notes: form.notes.trim(),
        whatsappConsent: Boolean(form.whatsappConsent),
        ...(form.expectedPrice !== '' && { expectedPrice: Number(form.expectedPrice) }),
        ...(form.whatsappConsent && form.contactMobile.trim() && { contactMobile: form.contactMobile.trim() })
      };
      const { data } = await createProductRequest(payload);
      setSubmittedRequest(data.data);
      toast.success('Product request submitted!');
      if (onSuccess) onSuccess(data.data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit product request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="request-product-title">
      <div className="bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden animate-fadeIn">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-navy-800 bg-slate-50 dark:bg-navy-950">
          <div>
            <h2 id="request-product-title" className="text-lg font-bold text-slate-900 dark:text-white">+ Request a Product</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">Can&apos;t find what you need? Request it and we&apos;ll arrange stock for you.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close request modal" className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-white rounded-lg">
            <FiX className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6">
          {!user ? (
            <div className="text-center py-6 space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Please sign in to submit a product request so we can notify you when it becomes available.
              </p>
              <div className="flex justify-center gap-3">
                <button type="button" onClick={onClose} className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-navy-700 text-sm font-semibold text-slate-600 dark:text-slate-300">
                  Cancel
                </button>
                <Link to="/login" onClick={onClose} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-mint-500 text-navy-950 font-bold text-sm hover:bg-mint-400">
                  <FiLogIn /> Login to Request
                </Link>
              </div>
            </div>
          ) : submittedRequest ? (
            <div className="text-center py-4 space-y-4">
              <div className="w-12 h-12 rounded-full bg-mint-500/20 text-mint-500 flex items-center justify-center mx-auto">
                <FiCheckCircle className="w-7 h-7" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Request Received!</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  We&apos;ve logged your request for <strong className="text-slate-800 dark:text-slate-200">{submittedRequest.productName}</strong>. You can track approval and expected availability anytime.
                </p>
              </div>
              <div className="flex justify-center gap-3 pt-2">
                <Link to="/product-requests" onClick={onClose} className="px-4 py-2.5 rounded-xl bg-mint-500 text-navy-950 font-bold text-sm hover:bg-mint-400">
                  View My Requests
                </Link>
                <button type="button" onClick={onClose} className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-navy-700 text-sm font-semibold text-slate-600 dark:text-slate-300">
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Product Name *</label>
                <input
                  type="text"
                  required
                  value={form.productName}
                  onChange={e => setForm({ ...form, productName: e.target.value })}
                  placeholder="e.g., Samrat Atta"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Brand</label>
                  <input
                    type="text"
                    value={form.brand}
                    onChange={e => setForm({ ...form, brand: e.target.value })}
                    placeholder="e.g., Samrat / Aashirvaad"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Pack Size</label>
                  <input
                    type="text"
                    value={form.packSize}
                    onChange={e => setForm({ ...form, packSize: e.target.value })}
                    placeholder="e.g., 5kg, 1L, 500g"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Required Qty *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={form.quantityRequested}
                    onChange={e => setForm({ ...form, quantityRequested: e.target.value })}
                    className="w-full px-3 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Unit</label>
                  <select
                    value={form.unit}
                    onChange={e => setForm({ ...form, unit: e.target.value })}
                    className="w-full px-3 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  >
                    <option value="packet">Packet</option>
                    <option value="kg">Kg</option>
                    <option value="piece">Piece</option>
                    <option value="box">Box</option>
                    <option value="l">Litre</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Expected Price (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.expectedPrice}
                    onChange={e => setForm({ ...form, expectedPrice: e.target.value })}
                    placeholder="Optional"
                    className="w-full px-3 py-2.5 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Additional Info (Optional)</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={e => setForm({ ...form, notes: e.target.value })}
                  placeholder="Any variant details, frequency (weekly/monthly for hotel/PG), etc."
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
              </div>

              <div className="p-3 bg-slate-50 dark:bg-navy-950 border border-slate-200 dark:border-navy-800 rounded-xl space-y-2">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.whatsappConsent}
                    onChange={e => setForm({ ...form, whatsappConsent: e.target.checked })}
                    className="mt-0.5 rounded border-slate-400 text-mint-500 focus:ring-mint-500"
                  />
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Notify me on <strong>WhatsApp</strong> when this product request is approved or rejected (uses official WhatsApp Business notification).
                  </span>
                </label>
                {form.whatsappConsent && (
                  <input
                    type="tel"
                    value={form.contactMobile}
                    onChange={e => setForm({ ...form, contactMobile: e.target.value })}
                    placeholder="10-digit WhatsApp mobile number"
                    className="w-full px-3 py-2 bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 rounded-lg text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
                  />
                )}
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-navy-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-navy-800">
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className="flex-1 py-2.5 rounded-xl bg-mint-500 text-navy-950 font-bold text-sm hover:bg-mint-400 disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-mint-500/20">
                  <FiSend className="w-4 h-4" /> {submitting ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
