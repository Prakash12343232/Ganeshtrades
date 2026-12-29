import { useState, useRef } from 'react';
import { verifyPayment } from '../../services/api';
import toast from 'react-hot-toast';
import { FiCheck } from 'react-icons/fi';

const MODE_LABELS = {
  upi: 'UPI',
  debit_card: 'Debit Card',
  credit_card: 'Credit Card',
  net_banking: 'Net Banking'
};

export default function PaymentGatewayModal({ open, onClose, orderNumber, amount, paymentMode, gatewayData, onSuccess }) {
  const [cardForm, setCardForm] = useState({ number: '', expiry: '', cvv: '', name: '' });
  const [upiId, setUpiId] = useState('');
  const [selectedBank, setSelectedBank] = useState('');
  const [paymentProcessing, setPaymentProcessing] = useState(false);
  const paymentAttemptRef = useRef(null);

  if (!open) return null;

  const handleAuthorize = async () => {
    if (!gatewayData) return;
    if (!paymentAttemptRef.current || paymentAttemptRef.current.gatewayOrderId !== gatewayData.gatewayOrderId) {
      paymentAttemptRef.current = {
        gatewayOrderId: gatewayData.gatewayOrderId,
        gatewayPaymentId: 'pay_' + Math.random().toString(36).substring(2, 14),
        gatewaySignature: 'sig_' + Math.random().toString(36).substring(2, 18)
      };
    }
    setPaymentProcessing(true);
    try {
      await new Promise(r => setTimeout(r, 1500));
      await verifyPayment({
        gatewayOrderId: gatewayData.gatewayOrderId,
        gatewayPaymentId: paymentAttemptRef.current.gatewayPaymentId,
        gatewaySignature: paymentAttemptRef.current.gatewaySignature
      });
      paymentAttemptRef.current = null;
      toast.success('💳 Payment successful! Order confirmed.');
      onSuccess?.();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Payment verification failed');
    } finally {
      setPaymentProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-navy-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-fadeIn">
      <div className="bg-navy-900 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-5 border border-navy-700 text-slate-100">
        <div className="flex items-center justify-between border-b border-navy-800 pb-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/logo.png"
              alt="Ganesh Trades Logo"
              className="w-10 h-10 object-contain drop-shadow-[0_2px_8px_rgba(52,211,153,0.3)]"
            />
            <div>
              <h3 className="font-bold text-white text-sm">Ganesh Trades Gateway</h3>
              <p className="text-[10px] text-slate-400">Order #{orderNumber}</p>
            </div>
          </div>
          <span className="text-lg font-bold text-mint-400">₹{amount?.toFixed(2)}</span>
        </div>

        <div className="space-y-4">
          <div className="bg-navy-950 p-3 rounded-xl border border-navy-800 text-xs flex justify-between">
            <span className="text-slate-400">Selected Mode:</span>
            <span className="font-bold capitalize text-mint-400">{MODE_LABELS[paymentMode] || paymentMode?.replace('_', ' ')}</span>
          </div>

          {paymentMode === 'upi' && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Enter VPA / UPI ID</label>
              <input type="text" value={upiId} onChange={e => setUpiId(e.target.value)} placeholder="username@upi or mobile@paytm"
                className="w-full px-3 py-2 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" />
            </div>
          )}

          {(paymentMode === 'debit_card' || paymentMode === 'credit_card') && (
            <div className="space-y-2">
              <input type="text" placeholder="Card Number (16 digits)" value={cardForm.number} onChange={e => setCardForm({...cardForm, number: e.target.value})}
                className="w-full px-3 py-2 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" maxLength={16} />
              <div className="grid grid-cols-2 gap-2">
                <input type="text" placeholder="MM/YY" value={cardForm.expiry} onChange={e => setCardForm({...cardForm, expiry: e.target.value})}
                  className="px-3 py-2 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" maxLength={5} />
                <input type="password" placeholder="CVV" value={cardForm.cvv} onChange={e => setCardForm({...cardForm, cvv: e.target.value})}
                  className="px-3 py-2 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-500" maxLength={4} />
              </div>
            </div>
          )}

          {paymentMode === 'net_banking' && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Select Bank</label>
              <select value={selectedBank} onChange={e => setSelectedBank(e.target.value)} className="w-full px-3 py-2 bg-navy-950 border border-navy-700 text-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-mint-500">
                <option value="">Choose Bank</option>
                <option value="sbi">State Bank of India</option>
                <option value="hdfc">HDFC Bank</option>
                <option value="icici">ICICI Bank</option>
                <option value="axis">Axis Bank</option>
              </select>
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2">
          <button onClick={handleAuthorize} disabled={paymentProcessing}
            className="w-full py-3 bg-mint-500 hover:bg-mint-400 text-slate-950 font-extrabold rounded-xl text-sm transition-all shadow-lg shadow-mint-500/20 flex items-center justify-center gap-2 cursor-pointer">
            {paymentProcessing ? (
              <span className="flex items-center gap-2"><span className="animate-spin rounded-full h-4 w-4 border-2 border-slate-950 border-t-transparent"></span> Processing Payment...</span>
            ) : (
              <><FiCheck /> Authorize Payment of ₹{amount?.toFixed(2)}</>
            )}
          </button>
          <button onClick={onClose} disabled={paymentProcessing}
            className="w-full py-2 text-slate-400 hover:text-slate-200 text-xs text-center">
            Cancel Transaction
          </button>
        </div>
      </div>
    </div>
  );
}