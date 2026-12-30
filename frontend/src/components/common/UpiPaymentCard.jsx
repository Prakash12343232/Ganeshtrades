import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import toast from 'react-hot-toast';
import { FiCheck, FiCopy, FiExternalLink, FiSmartphone, FiClock } from 'react-icons/fi';
import { submitUpiReference } from '../../services/api';

export function buildUpiUri({ upiId, merchantName = 'Ganesh Trades', amount, orderNumber }) {
  if (!upiId) return '';
  const params = new URLSearchParams({
    pa: upiId,
    pn: merchantName || 'Ganesh Trades',
    tn: orderNumber ? `Order ${orderNumber}` : 'Ganesh Trades Order',
    cu: 'INR'
  });
  if (Number.isFinite(Number(amount)) && Number(amount) > 0) {
    params.set('am', Number(amount).toFixed(2));
  }
  return `upi://pay?${params.toString()}`;
}

export default function UpiPaymentCard({
  orderId,
  orderNumber,
  amount,
  upiId = '',
  merchantName = 'Ganesh Trades',
  qrImageUrl = '',
  existingReference = '',
  onReferenceSaved
}) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [utrInput, setUtrInput] = useState(existingReference || '');
  const [savingUtr, setSavingUtr] = useState(false);

  const cleanUpiId = String(upiId || '').trim();
  const upiUri = useMemo(
    () => buildUpiUri({ upiId: cleanUpiId, merchantName, amount, orderNumber }),
    [cleanUpiId, merchantName, amount, orderNumber]
  );

  useEffect(() => {
    setUtrInput(existingReference || '');
  }, [existingReference]);

  useEffect(() => {
    let active = true;
    if (!upiUri) {
      setQrDataUrl('');
      return () => { active = false; };
    }
    QRCode.toDataURL(upiUri, {
      width: 240,
      margin: 2,
      color: { dark: '#0B1020', light: '#FFFFFF' }
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => { active = false; };
  }, [upiUri]);

  const handleCopyUpi = async () => {
    if (!cleanUpiId) return;
    try {
      await navigator.clipboard.writeText(cleanUpiId);
      setCopied(true);
      toast.success('UPI ID copied!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Copy failed. Please copy manually.');
    }
  };

  const handleSubmitUtr = async (e) => {
    e.preventDefault();
    const cleaned = utrInput.trim();
    if (!/^[a-zA-Z0-9._-]{6,35}$/.test(cleaned)) {
      toast.error('Enter a valid 6–35 character UPI Transaction / UTR ID');
      return;
    }
    setSavingUtr(true);
    try {
      const { data } = await submitUpiReference(orderId, { upiReference: cleaned });
      toast.success('UTR saved! Payment stays pending until bank receipt is confirmed.');
      onReferenceSaved?.(data.data);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save UPI reference');
    } finally {
      setSavingUtr(false);
    }
  };

  const displayQr = qrDataUrl || qrImageUrl;

  return (
    <div className="bg-navy-900 rounded-2xl border border-mint-500/40 p-6 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-bold text-mint-300 flex items-center gap-2">
            <FiSmartphone className="w-4 h-4" /> Pay via UPI QR / UPI ID
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Order stays <span className="text-amber-300 font-semibold">Pending</span> until store confirms receipt in bank.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
          <FiClock className="w-3 h-3" /> Pending Verification
        </span>
      </div>

      {cleanUpiId || qrImageUrl ? (
        <>
          {displayQr && (
            <div className="flex flex-col items-center bg-white rounded-2xl p-4 border border-slate-200">
              <img
                src={displayQr}
                alt={`UPI QR Code for Order ${orderNumber}`}
                className="w-48 h-48 object-contain"
              />
              <p className="text-xs font-bold text-slate-900 mt-2">
                {merchantName} · ₹{Number(amount || 0).toFixed(2)}
              </p>
              <p className="text-[11px] text-slate-500">Scan with GPay, PhonePe, Paytm or BHIM</p>
            </div>
          )}

          {cleanUpiId && (
            <div className="bg-navy-950 rounded-xl border border-navy-800 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-400">Merchant UPI ID</p>
                  <p className="text-sm font-mono font-bold text-white truncate" data-testid="merchant-upi-id">
                    {cleanUpiId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCopyUpi}
                  className="px-3 py-1.5 rounded-lg bg-navy-800 hover:bg-navy-700 text-mint-300 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copied ? <FiCheck className="w-3.5 h-3.5" /> : <FiCopy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              {upiUri && (
                <a
                  href={upiUri}
                  className="w-full py-2.5 rounded-xl bg-mint-500 hover:bg-mint-400 text-navy-950 font-extrabold text-sm flex items-center justify-center gap-2 transition-colors shadow-md shadow-mint-500/20"
                >
                  <FiExternalLink className="w-4 h-4" /> Open UPI App to Pay ₹{Number(amount || 0).toFixed(2)}
                </a>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200">
          Store UPI ID is being configured. You can confirm payment directly with the owner or pay via WhatsApp / Cash on Delivery.
        </div>
      )}

      {orderId && (
        <form onSubmit={handleSubmitUtr} className="pt-2 border-t border-navy-800 space-y-2">
          <label className="block text-xs font-semibold text-slate-300">
            Already paid? Enter UPI Transaction / UTR ID (optional)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={utrInput}
              onChange={(e) => setUtrInput(e.target.value)}
              placeholder="e.g. 432198765432"
              maxLength={35}
              className="flex-1 min-w-0 px-3 py-2 bg-navy-950 border border-navy-700 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-mint-500"
            />
            <button
              type="submit"
              disabled={savingUtr}
              className="px-4 py-2 rounded-lg bg-navy-800 hover:bg-navy-700 border border-mint-500/30 text-mint-300 text-xs font-bold disabled:opacity-50 shrink-0 cursor-pointer"
            >
              {savingUtr ? 'Saving...' : existingReference ? 'Update UTR' : 'Submit UTR'}
            </button>
          </div>
          {existingReference && (
            <p className="text-[11px] text-mint-300">
              Submitted UTR: <span className="font-mono font-bold">{existingReference}</span> (awaiting bank confirmation)
            </p>
          )}
        </form>
      )}
    </div>
  );
}
