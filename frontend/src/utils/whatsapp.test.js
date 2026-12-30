import { describe, it, expect } from 'vitest';
import {
  buildWhatsAppUrl,
  buildProductWhatsAppMessage,
  buildCartWhatsAppMessage,
  buildOrderWhatsAppMessage,
  DEFAULT_WHATSAPP_NUMBER
} from './whatsapp';

describe('WhatsApp wa.me order helpers', () => {
  it('builds encoded wa.me URL with configured/default number', () => {
    const url = buildWhatsAppUrl('Hi Ganesh Trades!');
    expect(url).toBe(`https://wa.me/${DEFAULT_WHATSAPP_NUMBER}?text=Hi%20Ganesh%20Trades!`);
  });

  it('formats product WhatsApp message for unit and loose products', () => {
    const unitMsg = buildProductWhatsAppMessage(
      { name: 'Sunflower Oil', price: 160, unit: 'L', allowLooseSelling: false },
      { quantity: 2, user: { name: 'Ramesh', mobile: '9876543210' } }
    );
    expect(unitMsg).toContain('Sunflower Oil');
    expect(unitMsg).toContain('2 L');
    expect(unitMsg).toContain('₹320.00');
    expect(unitMsg).toContain('Ramesh — 9876543210');

    const looseMsg = buildProductWhatsAppMessage(
      { name: 'Toor Dal', pricePerKg: 140, allowLooseSelling: true, minOrderQtyGrams: 500 },
      { grams: 1500 }
    );
    expect(looseMsg).toContain('Toor Dal');
    expect(looseMsg).toContain('1.5 kg');
    expect(looseMsg).toContain('₹210.00');
  });

  it('formats cart WhatsApp message with items, total, delivery, and address', () => {
    const msg = buildCartWhatsAppMessage({
      items: [
        { name: 'Basmati Rice', isLoose: true, pricePerKg: 120, quantityGrams: 2000 },
        { name: 'Ghee 500ml', isLoose: false, price: 310, quantity: 1 }
      ],
      totalAmount: 550,
      deliveryType: 'scheduled',
      scheduledDate: '2026-12-31',
      timeSlot: '10 AM - 12 PM',
      notes: 'Call before arriving',
      user: {
        name: 'Asha',
        mobile: '9988776655',
        address: { street: 'Main Road', city: 'Pune', pincode: '411001' }
      }
    });

    expect(msg).toContain('Basmati Rice — 2 kg (₹240.00)');
    expect(msg).toContain('Ghee 500ml × 1 (₹310.00)');
    expect(msg).toContain('Total Payable: ₹550.00');
    expect(msg).toContain('Scheduled (2026-12-31 10 AM - 12 PM)');
    expect(msg).toContain('Main Road, Pune, 411001');
    expect(msg).toContain('Notes: Call before arriving');
  });

  it('formats order WhatsApp message including UTR when submitted', () => {
    const msg = buildOrderWhatsAppMessage({
      orderNumber: 'ORD-2026-099',
      finalAmount: 420,
      paymentMethod: 'upi',
      paymentStatus: 'pending',
      upiReference: 'UTR123456789',
      items: [{ name: 'Sugar', isLoose: true, quantityGrams: 1000 }]
    });

    expect(msg).toContain('Order #ORD-2026-099');
    expect(msg).toContain('Total: ₹420.00');
    expect(msg).toContain('UPI (pending)');
    expect(msg).toContain('UPI Ref / UTR: UTR123456789');
  });
});
