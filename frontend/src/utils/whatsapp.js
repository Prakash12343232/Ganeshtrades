import { calculateLoosePrice, formatWeight, getDisplayRate } from './quantity';

export const DEFAULT_WHATSAPP_NUMBER = '918010412539';

export function getWhatsAppNumber() {
  const configured = (import.meta.env?.VITE_WHATSAPP_NUMBER || '').replace(/\D/g, '');
  return configured || DEFAULT_WHATSAPP_NUMBER;
}

export function buildWhatsAppUrl(message = 'Hi Ganesh Trades!') {
  const number = getWhatsAppNumber();
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}

export function buildProductWhatsAppMessage(product, { quantity = 1, grams, user } = {}) {
  if (!product) return 'Hi Ganesh Trades, I want to enquire about a product.';
  const isLoose = Boolean(product.allowLooseSelling);
  const rate = getDisplayRate(product, user);
  const effectiveGrams = isLoose
    ? Math.max(1, Number(grams) || Number(product.minOrderQtyGrams) || 500)
    : 0;
  const qtyText = isLoose
    ? formatWeight(effectiveGrams)
    : `${Math.max(1, Number(quantity) || 1)} ${product.unit || 'unit'}`;
  const estTotal = isLoose
    ? calculateLoosePrice(rate, effectiveGrams)
    : Number(rate || 0) * Math.max(1, Number(quantity) || 1);

  const lines = [
    'Hi Ganesh Trades! I would like to order:',
    `• Product: ${product.name}`,
    `• Quantity: ${qtyText}`,
    `• Rate: ₹${Number(rate || 0).toFixed(2)} / ${isLoose ? 'kg' : product.unit || 'unit'}`,
    `• Estimated Total: ₹${Number(estTotal || 0).toFixed(2)}`
  ];
  if (user?.name || user?.mobile) {
    lines.push(`• Customer: ${[user?.name, user?.mobile].filter(Boolean).join(' — ')}`);
  }
  return lines.join('\n');
}

export function buildCartWhatsAppMessage({
  items = [],
  totalAmount = 0,
  deliveryType = 'instant',
  scheduledDate = '',
  timeSlot = '',
  notes = '',
  user = null
} = {}) {
  if (!items.length) return 'Hi Ganesh Trades! I would like to place a grocery order.';

  const itemLines = items.map((item, idx) => {
    if (item.isLoose) {
      const rate = Number(item.pricePerKg ?? item.price ?? 0);
      const lineTotal = calculateLoosePrice(rate, item.quantityGrams);
      return `${idx + 1}. ${item.name} — ${formatWeight(item.quantityGrams)} (₹${lineTotal.toFixed(2)})`;
    }
    const lineTotal = Number(item.price || 0) * Number(item.quantity || 1);
    return `${idx + 1}. ${item.name} × ${item.quantity} (₹${lineTotal.toFixed(2)})`;
  });

  const deliveryLabel = deliveryType === 'scheduled'
    ? `Scheduled (${[scheduledDate, timeSlot].filter(Boolean).join(' ') || 'Slot TBD'})`
    : 'Instant Delivery';

  const lines = [
    'Hi Ganesh Trades! I would like to place this order:',
    '',
    ...itemLines,
    '',
    `Total Payable: ₹${Number(totalAmount || 0).toFixed(2)}`,
    `Delivery: ${deliveryLabel}`
  ];

  if (user?.name || user?.mobile) {
    lines.push(`Customer: ${[user?.name, user?.mobile].filter(Boolean).join(' — ')}`);
  }
  const addrParts = [
    user?.address?.street,
    user?.address?.area,
    user?.address?.city,
    user?.address?.pincode
  ].filter(Boolean);
  if (addrParts.length) {
    lines.push(`Address: ${addrParts.join(', ')}`);
  }
  if (notes?.trim()) {
    lines.push(`Notes: ${notes.trim()}`);
  }

  return lines.join('\n');
}

export function buildOrderWhatsAppMessage(order) {
  if (!order) return 'Hi Ganesh Trades! Checking on my order.';

  const items = Array.isArray(order.items) ? order.items : [];
  const itemLines = items.map((item, idx) => {
    const qty = item.isLoose
      ? formatWeight(item.quantityGrams || item.quantity)
      : `${item.quantity} unit(s)`;
    return `${idx + 1}. ${item.name} (${qty})`;
  });

  const lines = [
    `Hi Ganesh Trades! Regarding Order #${order.orderNumber}:`,
    ...itemLines,
    `Total: ₹${Number(order.finalAmount ?? order.totalAmount ?? 0).toFixed(2)}`,
    `Payment: ${(order.paymentMethod || '').toUpperCase()} (${order.paymentStatus || 'pending'})`
  ];
  if (order.upiReference) {
    lines.push(`UPI Ref / UTR: ${order.upiReference}`);
  }
  return lines.join('\n');
}
