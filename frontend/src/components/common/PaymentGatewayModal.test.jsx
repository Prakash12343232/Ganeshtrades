import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';

vi.mock('../../services/api', () => ({
  verifyPayment: vi.fn()
}));

vi.mock('../../utils/cashfree', () => ({
  openCashfreeCheckout: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn()
  })
}));

const { verifyPayment } = await import('../../services/api');
const { openCashfreeCheckout } = await import('../../utils/cashfree');
const { default: PaymentGatewayModal } = await import('./PaymentGatewayModal.jsx');

const baseProps = {
  open: true,
  onClose: vi.fn(),
  orderNumber: 'GT20260001',
  amount: 500,
  paymentMode: 'upi',
  gatewayData: {
    gateway: 'cashfree',
    cashfreeMode: 'sandbox',
    gatewayOrderId: 'gt_ord_1',
    paymentSessionId: 'session_test_1'
  },
  onSuccess: vi.fn()
};

describe('PaymentGatewayModal (Cashfree Web SDK v3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens Cashfree Drop-in modal once and verifies payment on server when paymentDetails resolves', async () => {
    openCashfreeCheckout.mockResolvedValue({ paymentDetails: { paymentMessage: 'Payment submitted' } });
    verifyPayment.mockResolvedValue({ data: { success: true, status: 'PAID' } });

    render(<PaymentGatewayModal {...baseProps} />);

    await waitFor(() => {
      expect(openCashfreeCheckout).toHaveBeenCalledTimes(1);
      expect(openCashfreeCheckout).toHaveBeenCalledWith({
        paymentSessionId: 'session_test_1',
        mode: 'sandbox',
        redirectTarget: '_modal'
      });
    });

    await waitFor(() => {
      expect(verifyPayment).toHaveBeenCalledWith({ gatewayOrderId: 'gt_ord_1' });
      expect(baseProps.onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(toast.success).toHaveBeenCalledWith('💳 Payment successful! Order confirmed.');
  });

  it('handles result.error neutrally without reporting payment failed', async () => {
    openCashfreeCheckout.mockResolvedValue({ error: { message: 'User closed popup' } });

    render(<PaymentGatewayModal {...baseProps} />);

    await screen.findByText('Payment Not Completed');
    expect(verifyPayment).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Payment was not completed.', { icon: 'ℹ️' });
  });

  it('stops client flow cleanly on result.redirect so return_url handles verification', async () => {
    openCashfreeCheckout.mockResolvedValue({ redirect: true });

    render(<PaymentGatewayModal {...baseProps} />);

    await screen.findByText('Redirecting to payment verification...');
    expect(verifyPayment).not.toHaveBeenCalled();
  });
});
