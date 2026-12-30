import { useNavigate, Link } from 'react-router-dom';
import { useCart } from '../../context/CartContext';
import { createOrder, checkServiceability, createPaymentOrder, getSettings } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { FiTrash2, FiMinus, FiPlus, FiAlertTriangle, FiCheckCircle, FiClock, FiCalendar, FiZap, FiCreditCard, FiSmartphone, FiGlobe, FiLock } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import ProductImage from '../../components/common/ProductImage';
import PaymentGatewayModal from '../../components/common/PaymentGatewayModal';
import EmptyState from '../../components/common/EmptyState';
import { SLOT_ICON_MAP, getAvailableSlots } from '../../utils/timeSlots';
import { useTimeSlots } from '../../utils/useTimeSlots';
import { calculateLoosePrice, formatWeight } from '../../utils/quantity';
import { buildWhatsAppUrl, buildCartWhatsAppMessage } from '../../utils/whatsapp';

function LooseQuantityEditor({ item, onChange }) {
  const [value, setValue] = useState(String(item.quantityGrams));
  const minGrams = Math.max(1, Number(item.minOrderQtyGrams) || 1);

  useEffect(() => {
    setValue(String(item.quantityGrams));
  }, [item.quantityGrams]);

  const commit = () => {
    const grams = Math.round(Number(value));
    if (!Number.isFinite(grams) || grams < minGrams) {
      setValue(String(item.quantityGrams));
      return;
    }
    const maxGrams = Number(item.stockGrams);
    onChange(item.product, Number.isFinite(maxGrams) && maxGrams > 0 ? Math.min(grams, maxGrams) : grams);
  };

  return (
    <div className="flex items-center gap-1.5">
      <input
        type="number"
        min="1"
        step="10"
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') commit(); }}
        aria-label="Loose quantity in grams"
        className="w-20 px-2 py-1.5 bg-white dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-lg text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-mint-500"
      />
      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">g</span>
    </div>
  );
}

export default function Cart() {
  const { items, removeFromCart, updateQuantity, updateLooseQuantity, clearCart, totalAmount } = useCart();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('upi_manual'); // 'upi_manual', 'cash', 'credit', 'online'
  const [onlineMode, setOnlineMode] = useState('upi'); // 'upi', 'debit_card', 'credit_card', 'net_banking'
  const [storeSettings, setStoreSettings] = useState({ isCashfreeEnabled: false, upiId: '', upiMerchantName: 'Ganesh Trades' });
  const [notes, setNotes] = useState('');
  const [serviceInfo, setServiceInfo] = useState(null);

  // Online Payment Gateway Modal (when Cashfree toggle is ON)
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [pendingOrderDetails, setPendingOrderDetails] = useState(null);

  // Scheduling state
  const [deliveryType, setDeliveryType] = useState('instant');
  const [scheduledDate, setScheduledDate] = useState('');
  const [timeSlot, setTimeSlot] = useState('');

  useEffect(() => {
    if (typeof getSettings !== 'function') return;
    let active = true;
    getSettings()
      .then((res) => {
        if (!active) return;
        const data = res?.data?.data;
        if (data) {
          setStoreSettings(data);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!storeSettings?.isCashfreeEnabled && paymentMethod === 'online') {
      setPaymentMethod('upi_manual');
    }
  }, [storeSettings?.isCashfreeEnabled, paymentMethod]);

  const verifyServiceability = useCallback(async () => {
    if (!user?.address?.lat || !user?.address?.lng) {
      setServiceInfo({ serviceable: false, message: 'Location not set.', distance: 0, radius: 15 });
      return;
    }
    try {
      const { data } = await checkServiceability(user.address.lat, user.address.lng);
      setServiceInfo(data.data);
    } catch { setServiceInfo(null); }
  }, [user?.address?.lat, user?.address?.lng]);

  useEffect(() => {
    if (items.length > 0 && user?.address?.lat && user?.address?.lng) verifyServiceability();
  }, [items.length, user?.address?.lat, user?.address?.lng, verifyServiceability]);

  const today = new Date();
  const getLocalYMD = (date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };
  const todayStr = getLocalYMD(today);
  const maxDate = new Date();
  maxDate.setDate(maxDate.getDate() + 30);
  const maxDateStr = getLocalYMD(maxDate);

  const timeSlots = useTimeSlots();

  const availableSlots = useMemo(() => getAvailableSlots(scheduledDate, todayStr, new Date(), timeSlots), [scheduledDate, todayStr, timeSlots]);

  useEffect(() => {
    if (timeSlot && !availableSlots.includes(timeSlot)) setTimeSlot('');
  }, [availableSlots, timeSlot]);

  useEffect(() => {
    if (user?.khataLocked && paymentMethod === 'credit') {
      setPaymentMethod('upi_manual');
    }
  }, [user?.khataLocked, paymentMethod]);

  const handlePlaceOrder = async () => {
    if (items.length === 0) return toast.error('Cart is empty');

    if (deliveryType === 'scheduled') {
      if (!scheduledDate) return toast.error('Please select a delivery date');
      if (!timeSlot) return toast.error('Please select a time slot');
    }

    if (user?.address?.lat && user?.address?.lng) {
      try {
        const { data } = await checkServiceability(user.address.lat, user.address.lng);
        if (!data.data.serviceable) { toast.error(data.data.message); setServiceInfo(data.data); return; }
      } catch { /* continue */ }
    }

    setLoading(true);
    let createdOrder = null;
    try {
      const backendPaymentMethod = paymentMethod === 'online'
        ? (onlineMode === 'upi' ? 'upi' : onlineMode === 'net_banking' ? 'bank_transfer' : 'card')
        : paymentMethod === 'upi_manual'
          ? 'upi'
          : paymentMethod;

      const orderData = {
        items: items.map(i => i.isLoose
          ? { product: i.product, quantityGrams: i.quantityGrams }
          : { product: i.product, quantity: i.quantity }),
        paymentMethod: backendPaymentMethod,
        notes,
        deliveryAddress: user?.address,
        deliveryType,
        ...(deliveryType === 'scheduled' && { scheduledDate, timeSlot })
      };

      const { data } = await createOrder(orderData);
      createdOrder = data.data;
      // The order now owns these cart items. Clear immediately so a retry
      // after a failed gateway init (or closing the payment modal) can never
      // place a duplicate order.
      clearCart();

      // If Cashfree online gateway is enabled and chosen, launch gateway modal
      if (paymentMethod === 'online' && storeSettings?.isCashfreeEnabled) {
        const payRes = await createPaymentOrder({ orderId: createdOrder._id, paymentMode: onlineMode });
        setPendingOrderDetails({ order: createdOrder, gatewayData: payRes.data.data });
        setShowPaymentModal(true);
      } else if (paymentMethod === 'upi_manual') {
        toast.success('Order placed! Scan the UPI QR or pay to UPI ID to finish.');
        navigate(`/orders/${createdOrder._id}`);
      } else {
        toast.success(deliveryType === 'scheduled' ? '📅 Order scheduled successfully!' : 'Order placed successfully!');
        navigate(`/orders/${createdOrder._id}`);
      }
    } catch (err) {
      if (createdOrder) {
        // The order was already placed, so taking the user to it (where the
        // payment can be resumed) beats telling them the order "failed".
        toast.error(err.response?.data?.message || 'Order placed; payment could not be started. Resume payment from the order page.');
        navigate(`/orders/${createdOrder._id}`);
      } else {
        toast.error(err.response?.data?.message || 'Failed to place order');
      }
    } finally { setLoading(false); }
  };

  const handlePaymentSuccess = async () => {
    if (!pendingOrderDetails) return;
    const { order } = pendingOrderDetails;
    setShowPaymentModal(false);
    clearCart();
    navigate(`/orders/${order._id}`);
  };

  // Show the empty-cart view unless the gateway modal is open — the order was
  // created and placed, so the modal (payment resume UPI/card/bank flow) must
  // stay visible even though the cart has already been cleared.
  if (items.length === 0 && !showPaymentModal) {
    return (
      <div className="py-8">
        <EmptyState
          icon="🛒"
          title="Your cart is empty"
          description="Add fresh wholesale or retail grocery items to your cart to get started."
          action={{ label: 'Browse Products', onClick: () => navigate('/products') }}
          secondaryAction={{ label: 'My Orders', to: '/orders' }}
        />
      </div>
    );
  }

  const isOutOfRange = serviceInfo && !serviceInfo.serviceable;
  const noLocation = !user?.address?.lat || !user?.address?.lng;
  const scheduleIncomplete = deliveryType === 'scheduled' && (!scheduledDate || !timeSlot);

  return (
    <div className="animate-fadeIn relative">
      <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-6">Shopping Cart ({items.length} items)</h1>

      {/* Serviceability Alerts */}
      {(isOutOfRange || noLocation) && (
        <div className={`mb-6 p-4 rounded-xl border flex items-start gap-3 ${noLocation ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-300 dark:border-amber-500/30' : 'bg-rose-50 dark:bg-rose-500/10 border-rose-300 dark:border-rose-500/30'}`}>
          <FiAlertTriangle className={`mt-0.5 flex-shrink-0 ${noLocation ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}`} />
          <div>
            <p className={`font-semibold text-sm ${noLocation ? 'text-amber-900 dark:text-amber-300' : 'text-rose-900 dark:text-rose-300'}`}>{noLocation ? 'Location Required' : 'Outside Delivery Area'}</p>
            <p className={`text-xs mt-0.5 ${noLocation ? 'text-amber-800 dark:text-amber-400/80' : 'text-rose-800 dark:text-rose-400/80'}`}>
              {noLocation ? 'Please update your profile with location access to place orders.' : serviceInfo?.message}
            </p>
          </div>
        </div>
      )}

      {serviceInfo?.serviceable && (
        <div className="mb-6 p-3 rounded-xl border bg-mint-50 dark:bg-mint-500/10 border-mint-300 dark:border-mint-500/30 flex items-center gap-2">
          <FiCheckCircle className="text-mint-600 dark:text-mint-400 flex-shrink-0" />
          <span className="text-sm text-mint-800 dark:text-mint-300 font-medium">Delivery available — {serviceInfo.distance} KM from Ganesh Trades</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Cart Items */}
        <div className="cart-items lg:col-span-2 space-y-4">
          {items.map(item => (
            <div key={`${item.product}-${item.isLoose ? 'loose' : 'unit'}`} className="bg-white dark:bg-navy-900 rounded-2xl border border-slate-200 dark:border-navy-800 p-4 flex flex-col sm:flex-row sm:items-center gap-4 hover:border-mint-500/30 transition-all shadow-sm">
              <div className="flex items-center gap-3.5 flex-1 min-w-0">
                <div className="w-16 h-16 bg-slate-100 dark:bg-navy-950 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden border border-slate-200 dark:border-navy-800">
                  <ProductImage src={item.image} alt={item.name} showFallbackLabel={false} />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold text-slate-900 dark:text-white text-sm truncate">{item.name}</h3>
                  {item.isLoose ? (
                    <p className="text-mint-600 dark:text-mint-400 font-bold">
                      ₹{Number(item.pricePerKg ?? item.price).toFixed(2)}<span className="text-xs font-medium">/kg</span>
                      {item.isWholesalePrice && (
                        <span className="ml-2 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-mint-500/15 text-mint-700 dark:text-mint-400 border border-mint-500/30">Wholesale</span>
                      )}
                    </p>
                  ) : (
                    <p className="text-mint-600 dark:text-mint-400 font-bold">
                      ₹{item.price}
                      {item.isWholesalePrice && (
                        <span className="ml-2 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-mint-500/15 text-mint-700 dark:text-mint-400 border border-mint-500/30">Wholesale</span>
                      )}
                    </p>
                  )}
                  {item.isLoose ? (
                    <>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {formatWeight(item.quantityGrams)} · min {formatWeight(item.minOrderQtyGrams || 1)}
                      </p>
                      {item.stockGrams != null && item.quantityGrams >= item.stockGrams && (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">Max available stock reached ({formatWeight(item.stockGrams)})</p>
                      )}
                    </>
                  ) : (
                    item.stock != null && item.quantity >= item.stock && item.stock > 0 && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">Max available stock reached ({item.stock})</p>
                    )
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-navy-800">
                {item.isLoose ? (
                  <LooseQuantityEditor item={item} onChange={updateLooseQuantity} />
                ) : (
                  <div className="flex items-center border border-slate-200 dark:border-navy-700 rounded-lg overflow-hidden bg-slate-50 dark:bg-navy-950">
                    <button onClick={() => updateQuantity(item.product, item.quantity - 1)} aria-label="Decrease quantity" className="p-2 hover:bg-slate-200 dark:hover:bg-navy-800 text-slate-700 dark:text-slate-300 transition-colors"><FiMinus className="w-3 h-3" /></button>
                    <span className="px-3 text-sm font-bold text-slate-900 dark:text-white">{item.quantity}</span>
                    <button
                      onClick={() => updateQuantity(item.product, item.quantity + 1)}
                      disabled={item.stock != null && item.quantity >= item.stock}
                      aria-label="Increase quantity"
                      className="p-2 hover:bg-slate-200 dark:hover:bg-navy-800 text-slate-700 dark:text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    ><FiPlus className="w-3 h-3" /></button>
                  </div>
                )}
                <span className="font-bold text-mint-600 dark:text-mint-400 min-w-20 text-right">
                  ₹{(item.isLoose ? calculateLoosePrice(item.pricePerKg ?? item.price, item.quantityGrams) : item.price * item.quantity).toFixed(2)}
                </span>
                <button onClick={() => removeFromCart(item.product, item.isLoose || false)} aria-label="Remove item" className="p-2 text-slate-500 dark:text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors"><FiTrash2 className="w-4 h-4" /></button>
              </div>
            </div>
          ))}
        </div>

        {/* Order Summary & Payment Gateway */}
        <div className="cart-summary space-y-4">
          {/* Delivery Option */}
          <div className="bg-white dark:bg-navy-900 rounded-2xl border border-slate-200 dark:border-navy-800 p-5 shadow-sm">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3 flex items-center gap-2"><FiClock className="text-mint-600 dark:text-mint-400" /> Delivery Option</h2>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setDeliveryType('instant')}
                className={`p-3 rounded-xl border-2 text-center transition-all cursor-pointer ${
                  deliveryType === 'instant'
                    ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20'
                    : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700'
                }`}>
                <FiZap className={`mx-auto mb-1 ${deliveryType === 'instant' ? 'text-mint-600 dark:text-mint-400' : 'text-slate-500 dark:text-slate-400'}`} />
                <p className={`text-sm font-bold ${deliveryType === 'instant' ? 'text-slate-900 dark:text-mint-300' : 'text-slate-800 dark:text-slate-300'}`}>Deliver Now</p>
                <p className={`text-xs mt-0.5 ${deliveryType === 'instant' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>ASAP delivery</p>
              </button>
              <button type="button" onClick={() => setDeliveryType('scheduled')}
                className={`p-3 rounded-xl border-2 text-center transition-all cursor-pointer ${
                  deliveryType === 'scheduled'
                    ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20'
                    : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700'
                }`}>
                <FiCalendar className={`mx-auto mb-1 ${deliveryType === 'scheduled' ? 'text-mint-600 dark:text-mint-400' : 'text-slate-500 dark:text-slate-400'}`} />
                <p className={`text-sm font-bold ${deliveryType === 'scheduled' ? 'text-slate-900 dark:text-mint-300' : 'text-slate-800 dark:text-slate-300'}`}>Schedule</p>
                <p className={`text-xs mt-0.5 ${deliveryType === 'scheduled' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>Pick date & time</p>
              </button>
            </div>

            {deliveryType === 'scheduled' && (
              <div className="mt-4 space-y-3 animate-fadeIn">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Delivery Date</label>
                  <input type="date" value={scheduledDate} onChange={e => setScheduledDate(e.target.value)}
                    min={todayStr} max={maxDateStr}
                    className="w-full px-3 py-2.5 bg-white dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-lg text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Time Slot</label>
                  {availableSlots.length === 0 ? (
                    <p className="text-xs text-rose-600 dark:text-rose-400 p-2.5 bg-rose-50 dark:bg-rose-500/10 rounded-lg border border-rose-200 dark:border-rose-500/20 font-medium">No slots available for today. Please choose a future date.</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-1.5 max-h-48 overflow-y-auto">
                      {availableSlots.map(slot => (
                        <button key={slot} type="button" onClick={() => setTimeSlot(slot)}
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-left transition-all cursor-pointer ${
                            timeSlot === slot
                              ? 'bg-mint-50 dark:bg-mint-500/10 border-mint-500 dark:border-mint-400 border-2 text-slate-900 dark:text-mint-300 font-bold'
                              : 'border border-slate-200 dark:border-navy-800 bg-white dark:bg-navy-950 text-slate-700 dark:text-slate-300 hover:border-mint-500/30'
                          }`}>
                          <span>{SLOT_ICON_MAP[slot] || '🕒'}</span>
                          <span>{slot}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Payment Method Selection */}
          <div className="bg-white dark:bg-navy-900 rounded-2xl border border-slate-200 dark:border-navy-800 p-5 space-y-4 shadow-sm">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white border-b border-slate-200 dark:border-navy-800 pb-2">Payment Method</h2>

            <div className="space-y-2.5">
              {/* UPI QR / UPI ID (Pending until bank confirm) */}
              <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition-all ${
                paymentMethod === 'upi_manual'
                  ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20 dark:ring-transparent'
                  : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700'
              }`}>
                <input type="radio" name="payment" value="upi_manual" checked={paymentMethod === 'upi_manual'} onChange={() => setPaymentMethod('upi_manual')} className="mt-1 text-mint-600 focus:ring-mint-500 h-4 w-4" />
                <div className="flex-1">
                  <span className={`text-sm font-bold flex items-center gap-1.5 ${
                    paymentMethod === 'upi_manual' ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-200'
                  }`}>
                    <FiSmartphone className={paymentMethod === 'upi_manual' ? 'text-mint-600 dark:text-mint-400' : 'text-slate-500 dark:text-slate-400'} /> UPI QR / UPI ID
                  </span>
                  <p className={`text-xs mt-0.5 ${
                    paymentMethod === 'upi_manual' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'
                  }`}>
                    Scan QR or pay via GPay, PhonePe, Paytm. Order stays pending until owner confirms in bank.
                  </p>
                  {paymentMethod === 'upi_manual' && storeSettings?.upiId && (
                    <p className="text-[11px] font-mono text-mint-700 dark:text-mint-300 mt-1.5">
                      UPI ID: <span className="font-bold">{storeSettings.upiId}</span> (QR shown after placing order)
                    </p>
                  )}
                </div>
              </label>

              {/* Cashfree Online Payment Gateway (shown only when toggle is ON) */}
              {storeSettings?.isCashfreeEnabled && (
                <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition-all ${
                  paymentMethod === 'online'
                    ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20 dark:ring-transparent'
                    : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700'
                }`}>
                  <input type="radio" name="payment" value="online" checked={paymentMethod === 'online'} onChange={() => setPaymentMethod('online')} className="mt-1 text-mint-600 focus:ring-mint-500 h-4 w-4" />
                  <div className="flex-1">
                    <span className={`text-sm font-bold flex items-center gap-1.5 ${
                      paymentMethod === 'online' ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-200'
                    }`}>
                      <FiLock className={paymentMethod === 'online' ? 'text-mint-600 dark:text-mint-400' : 'text-slate-500 dark:text-slate-400'} /> Online Payment Gateway
                    </span>
                    <p className={`text-xs mt-0.5 ${
                      paymentMethod === 'online' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'
                    }`}>Instant confirmation via UPI, Card, Net Banking</p>

                    {paymentMethod === 'online' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3 pt-3 border-t border-mint-200/60 dark:border-navy-800 animate-fadeIn">
                        {[
                          { id: 'upi', label: 'UPI / GPay / PhonePe', icon: <FiSmartphone /> },
                          { id: 'debit_card', label: 'Debit Card', icon: <FiCreditCard /> },
                          { id: 'credit_card', label: 'Credit Card', icon: <FiCreditCard /> },
                          { id: 'net_banking', label: 'Net Banking', icon: <FiGlobe /> },
                        ].map(mode => (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => setOnlineMode(mode.id)}
                            className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                              onlineMode === mode.id
                                ? 'bg-mint-500 text-white border-mint-500 font-bold shadow-sm ring-1 ring-mint-600/30'
                                : 'bg-white dark:bg-navy-900 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-navy-800 hover:border-mint-500/40 hover:bg-slate-50 dark:hover:bg-navy-800'
                            }`}
                          >
                            <span className={onlineMode === mode.id ? 'text-current' : 'text-mint-600 dark:text-mint-400'}>{mode.icon}</span>
                            <span>{mode.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </label>
              )}

              {/* Cash on Delivery */}
              <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition-all ${
                paymentMethod === 'cash'
                  ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20 dark:ring-transparent'
                  : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700'
              }`}>
                <input type="radio" name="payment" value="cash" checked={paymentMethod === 'cash'} onChange={() => setPaymentMethod('cash')} className="mt-1 text-mint-600 focus:ring-mint-500 h-4 w-4" />
                <div>
                  <span className={`text-sm font-bold flex items-center gap-1.5 ${
                    paymentMethod === 'cash' ? 'text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-200'
                  }`}>💵 Cash on Delivery</span>
                  <p className={`text-xs mt-0.5 ${
                    paymentMethod === 'cash' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'
                  }`}>Pay cash when order arrives</p>
                </div>
              </label>

              {/* Credit (Khata) System */}
              <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 transition-all ${
                user?.khataLocked
                  ? 'border-rose-500/40 bg-rose-50/70 dark:bg-rose-500/10 cursor-not-allowed opacity-85'
                  : paymentMethod === 'credit'
                    ? 'border-mint-500 dark:border-mint-400 bg-mint-50/80 dark:bg-mint-500/10 shadow-sm ring-1 ring-mint-500/20 dark:ring-transparent cursor-pointer'
                    : 'border-slate-200 dark:border-navy-800 bg-slate-50/70 dark:bg-navy-950 hover:bg-slate-100 dark:hover:bg-navy-850 hover:border-slate-300 dark:hover:border-navy-700 cursor-pointer'
              }`}>
                <input
                  type="radio"
                  name="payment"
                  value="credit"
                  checked={!user?.khataLocked && paymentMethod === 'credit'}
                  disabled={Boolean(user?.khataLocked)}
                  onChange={() => {
                    if (!user?.khataLocked) setPaymentMethod('credit');
                  }}
                  className="mt-1 text-mint-600 focus:ring-mint-500 h-4 w-4 disabled:opacity-50"
                />
                <div className="flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-sm font-bold flex items-center gap-1.5 ${
                      user?.khataLocked
                        ? 'text-rose-700 dark:text-rose-300'
                        : paymentMethod === 'credit'
                          ? 'text-slate-900 dark:text-white'
                          : 'text-slate-800 dark:text-slate-200'
                    }`}>📖 Credit (Khata Account)</span>
                    {user?.khataLocked && (
                      <span className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-full bg-rose-500 text-white">
                        Khata Locked
                      </span>
                    )}
                  </div>
                  {user?.khataLocked ? (
                    <p className="text-xs mt-1 text-rose-700 dark:text-rose-300 font-medium">
                      Credit orders are disabled.{user?.khataLockReason ? ` Reason: ${user.khataLockReason}.` : ''} You can still pay via Online Payment or Cash on Delivery.
                    </p>
                  ) : (
                    <p className={`text-xs mt-0.5 ${
                      paymentMethod === 'credit' ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-500 dark:text-slate-400'
                    }`}>Add to your monthly Khata balance</p>
                  )}
                </div>
              </label>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Order Notes (Optional)</label>
              <textarea value={notes} onChange={e => setNotes(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-navy-950 border border-slate-200 dark:border-navy-700 rounded-xl text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500 placeholder-slate-400 dark:placeholder-slate-500" rows={2} placeholder="Instructions for seller/delivery rider..." />
            </div>

            <div className="border-t border-slate-200 dark:border-navy-800 pt-3 space-y-2 text-sm">
              <div className="flex justify-between text-slate-600 dark:text-slate-400"><span>Subtotal</span><span className="font-semibold text-slate-900 dark:text-slate-200">₹{totalAmount.toFixed(2)}</span></div>
              <div className="flex justify-between text-slate-600 dark:text-slate-400"><span>Delivery</span><span className="text-mint-600 dark:text-mint-400 font-bold">Free</span></div>
              <div className="flex justify-between font-bold text-slate-900 dark:text-white text-lg pt-2 border-t border-slate-200 dark:border-navy-800"><span>Total Payable</span><span className="text-mint-600 dark:text-mint-400">₹{totalAmount.toFixed(2)}</span></div>
            </div>

            <button
              onClick={handlePlaceOrder}
              disabled={loading || isOutOfRange || noLocation || scheduleIncomplete}
              className={`w-full mt-2 py-3.5 rounded-xl font-extrabold transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 ${
                isOutOfRange || noLocation
                  ? 'bg-rose-600 text-white cursor-not-allowed shadow-rose-600/20'
                  : scheduleIncomplete
                    ? 'bg-slate-200 dark:bg-navy-800 text-slate-600 dark:text-slate-400 cursor-not-allowed border border-slate-300 dark:border-navy-700'
                    : loading
                      ? 'bg-mint-500 text-white cursor-wait shadow-mint-500/20'
                      : 'bg-mint-500 hover:bg-mint-600 dark:hover:bg-mint-400 active:scale-[0.99] text-white shadow-mint-500/25 cursor-pointer'
              }`}
              id="checkout-btn"
            >
              {loading ? (
                <span className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent"></span>
              ) : isOutOfRange || noLocation ? (
                <FiAlertTriangle className="w-4 h-4" />
              ) : scheduleIncomplete ? (
                <FiCalendar className="w-4 h-4" />
              ) : paymentMethod === 'online' ? (
                <FiLock className="w-4 h-4" />
              ) : null}

              {loading
                ? (paymentMethod === 'online' ? 'Initiating Payment...' : 'Placing Order...')
                : isOutOfRange
                  ? 'Outside Delivery Area'
                  : noLocation
                    ? 'Location Required to Order'
                    : scheduleIncomplete
                      ? 'Select Delivery Date & Time'
                      : paymentMethod === 'online'
                        ? `Pay ₹${totalAmount.toFixed(2)} Online`
                        : 'Place Order'}
            </button>

            <a
              href={buildWhatsAppUrl(buildCartWhatsAppMessage({
                items,
                totalAmount,
                deliveryType,
                scheduledDate,
                timeSlot,
                notes,
                user
              }))}
              target="_blank"
              rel="noopener noreferrer"
              id="whatsapp-cart-btn"
              className="w-full py-3 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-2 border border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
            >
              <FaWhatsapp className="w-4 h-4 shrink-0" /> Order on WhatsApp
            </a>

            <p className="text-[11px] text-center text-slate-500 dark:text-slate-400 leading-relaxed">
              By placing this order you agree to our{' '}
              <Link to="/terms" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">Terms</Link>,{' '}
              <Link to="/refund-policy" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">Refund Policy</Link> and{' '}
              <Link to="/shipping-policy" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">Shipping Policy</Link>.
            </p>
          </div>
        </div>
      </div>

      {/* Online Payment Simulated Gateway Modal */}
      {showPaymentModal && pendingOrderDetails && (
        <PaymentGatewayModal
          open={showPaymentModal}
          onClose={() => {
            // The order exists already; closing the modal drops the user onto
            // the order page where the aborted payment can be resumed.
            const orderId = pendingOrderDetails.order._id;
            setShowPaymentModal(false);
            setPendingOrderDetails(null);
            navigate(`/orders/${orderId}`);
          }}
          orderNumber={pendingOrderDetails.order.orderNumber}
          amount={pendingOrderDetails.order.finalAmount}
          paymentMode={onlineMode}
          gatewayData={pendingOrderDetails.gatewayData}
          onSuccess={handlePaymentSuccess}
        />
      )}
    </div>
  );
}
