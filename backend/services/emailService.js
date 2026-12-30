const axios = require('axios');
const { formatWeight } = require('../utils/weight');

const RESEND_API_URL = 'https://api.resend.com/emails';
const DEFAULT_FROM_EMAIL = 'Ganesh Trades <onboarding@resend.dev>';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getNotifyRecipients() {
  const raw = process.env.ORDER_NOTIFY_EMAIL || process.env.ADMIN_GOOGLE_EMAIL || '';
  return raw
    .split(',')
    .map((email) => email.trim())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

function formatPaymentMethodLabel(method) {
  switch (method) {
    case 'upi':
      return 'UPI QR / UPI ID (Pending bank verification)';
    case 'cash':
      return 'Cash on Delivery (COD)';
    case 'credit':
      return 'Credit (Khata Account)';
    case 'card':
      return 'Card';
    case 'bank_transfer':
      return 'Bank Transfer';
    default:
      return method || 'N/A';
  }
}

function formatAddress(addr) {
  if (!addr) return 'Not provided';
  const parts = [addr.street, addr.area, addr.city, addr.pincode].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Coordinates only';
}

function formatItemQty(item) {
  if (item.isLoose) {
    return formatWeight(item.quantityGrams || item.quantity || 0);
  }
  return `${item.quantity || 1} unit(s)`;
}

async function sendEmail({ to, subject, html, text, replyTo }) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    return { sent: false, skipped: true, reason: 'RESEND_API_KEY not configured' };
  }

  const recipients = Array.isArray(to)
    ? to.map((e) => String(e).trim()).filter(Boolean)
    : [String(to || '').trim()].filter(Boolean);

  if (recipients.length === 0) {
    return { sent: false, skipped: true, reason: 'No recipient email configured' };
  }

  const from = (process.env.RESEND_FROM_EMAIL || '').trim() || DEFAULT_FROM_EMAIL;
  const payload = {
    from,
    to: recipients,
    subject,
    html,
    ...(text ? { text } : {}),
    ...(replyTo ? { reply_to: replyTo } : {})
  };

  try {
    const response = await axios.post(RESEND_API_URL, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: Number(process.env.EMAIL_TIMEOUT_MS) || 5000
    });
    return { sent: true, id: response?.data?.id || null };
  } catch (error) {
    const detail = error?.response?.data?.message || error?.message || 'Unknown email error';
    console.warn('⚠️ Resend email failed (non-fatal):', detail);
    return { sent: false, error: detail };
  }
}

async function sendNewOrderAlert({ order, customer }) {
  const recipients = getNotifyRecipients();
  if (recipients.length === 0 || !order) {
    return { sent: false, skipped: true, reason: 'Missing recipients or order' };
  }

  const customerName = customer?.name || 'Customer';
  const customerMobile = customer?.mobile || 'N/A';
  const amount = Number(order.finalAmount ?? order.totalAmount ?? 0).toFixed(2);
  const paymentLabel = formatPaymentMethodLabel(order.paymentMethod);
  const addressText = formatAddress(order.deliveryAddress);
  const deliveryMode = order.deliveryType === 'scheduled'
    ? `Scheduled (${order.scheduledDelivery?.timeSlot || 'Slot pending'})`
    : 'Instant Delivery';

  const items = Array.isArray(order.items) ? order.items : [];
  const itemRowsHtml = items
    .map((item) => {
      const qty = formatItemQty(item);
      const lineTotal = Number(item.total || 0).toFixed(2);
      return `<tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(item.name)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(qty)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;">&#8377;${escapeHtml(lineTotal)}</td>
      </tr>`;
    })
    .join('');

  const itemLinesText = items
    .map((item) => `- ${item.name} (${formatItemQty(item)}): Rs.${Number(item.total || 0).toFixed(2)}`)
    .join('\n');

  const subject = `New Order #${order.orderNumber} — Rs.${amount} (${customerName})`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;">
      <h2 style="color:#059669;margin-bottom:8px;">New Order Received — #${escapeHtml(order.orderNumber)}</h2>
      <p style="margin:4px 0;"><strong>Customer:</strong> ${escapeHtml(customerName)} (${escapeHtml(customerMobile)})</p>
      <p style="margin:4px 0;"><strong>Total Amount:</strong> &#8377;${escapeHtml(amount)}</p>
      <p style="margin:4px 0;"><strong>Payment:</strong> ${escapeHtml(paymentLabel)} — <em>${escapeHtml(order.paymentStatus || 'pending')}</em></p>
      <p style="margin:4px 0;"><strong>Delivery:</strong> ${escapeHtml(deliveryMode)}</p>
      <p style="margin:4px 0;"><strong>Address:</strong> ${escapeHtml(addressText)}</p>
      ${order.notes ? `<p style="margin:4px 0;"><strong>Notes:</strong> ${escapeHtml(order.notes)}</p>` : ''}
      <table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:14px;">
        <thead>
          <tr style="background:#f1f5f9;text-align:left;">
            <th style="padding:8px;">Item</th>
            <th style="padding:8px;">Qty / Weight</th>
            <th style="padding:8px;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>${itemRowsHtml}</tbody>
      </table>
    </div>
  `;

  const text = [
    `New Order #${order.orderNumber}`,
    `Customer: ${customerName} (${customerMobile})`,
    `Total: Rs.${amount}`,
    `Payment: ${paymentLabel} (${order.paymentStatus || 'pending'})`,
    `Delivery: ${deliveryMode}`,
    `Address: ${addressText}`,
    order.notes ? `Notes: ${order.notes}` : '',
    '',
    'Items:',
    itemLinesText
  ].filter(Boolean).join('\n');

  return sendEmail({
    to: recipients,
    subject,
    html,
    text,
    replyTo: customer?.email || undefined
  });
}

async function sendUpiReferenceAlert({ order, customer, upiReference }) {
  const recipients = getNotifyRecipients();
  if (recipients.length === 0 || !order) {
    return { sent: false, skipped: true, reason: 'Missing recipients or order' };
  }

  const customerName = customer?.name || 'Customer';
  const customerMobile = customer?.mobile || 'N/A';
  const amount = Number(order.finalAmount ?? order.totalAmount ?? 0).toFixed(2);
  const subject = `UPI UTR Submitted for #${order.orderNumber} — Rs.${amount}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;">
      <h2 style="color:#0284c7;margin-bottom:8px;">UPI Reference Submitted — #${escapeHtml(order.orderNumber)}</h2>
      <p>Customer <strong>${escapeHtml(customerName)}</strong> (${escapeHtml(customerMobile)}) submitted a UPI reference.</p>
      <p><strong>UTR / Reference:</strong> <code style="background:#f1f5f9;padding:3px 6px;border-radius:4px;">${escapeHtml(upiReference)}</code></p>
      <p><strong>Order Amount:</strong> &#8377;${escapeHtml(amount)}</p>
      <p style="color:#b45309;">Please verify receipt in your bank app and click <strong>Confirm Bank Payment</strong> in Admin Orders.</p>
    </div>
  `;
  const text = [
    `UPI UTR Submitted for Order #${order.orderNumber}`,
    `Customer: ${customerName} (${customerMobile})`,
    `UTR / Reference: ${upiReference}`,
    `Amount: Rs.${amount}`,
    'Please check your bank app and confirm payment in Admin Orders.'
  ].join('\n');

  return sendEmail({
    to: recipients,
    subject,
    html,
    text,
    replyTo: customer?.email || undefined
  });
}

async function sendContactEnquiryEmail({ name, phone, email, message }) {
  const recipients = getNotifyRecipients();
  if (recipients.length === 0) {
    return { sent: false, skipped: true, reason: 'Missing recipients' };
  }

  const subject = `New Website Enquiry from ${name}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;">
      <h2 style="color:#059669;margin-bottom:8px;">New Contact Enquiry — Ganesh Trades</h2>
      <p><strong>Name:</strong> ${escapeHtml(name)}</p>
      <p><strong>Phone:</strong> ${escapeHtml(phone || 'Not provided')}</p>
      <p><strong>Email:</strong> ${escapeHtml(email || 'Not provided')}</p>
      <p><strong>Message:</strong></p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:8px;white-space:pre-wrap;">${escapeHtml(message)}</div>
    </div>
  `;
  const text = [
    'New Contact Enquiry — Ganesh Trades',
    `Name: ${name}`,
    `Phone: ${phone || 'Not provided'}`,
    `Email: ${email || 'Not provided'}`,
    '',
    'Message:',
    message
  ].join('\n');

  return sendEmail({
    to: recipients,
    subject,
    html,
    text,
    replyTo: email || undefined
  });
}

module.exports = {
  RESEND_API_URL,
  DEFAULT_FROM_EMAIL,
  escapeHtml,
  getNotifyRecipients,
  sendEmail,
  sendNewOrderAlert,
  sendUpiReferenceAlert,
  sendContactEnquiryEmail
};
