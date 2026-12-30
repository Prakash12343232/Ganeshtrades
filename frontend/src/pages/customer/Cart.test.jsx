import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import toast from 'react-hot-toast';

const navigateMock = vi.fn();
const clearCartMock = vi.fn(() => {
  cartState.items = [];
});
const cartState = { items: [], totalAmount: 200 };
const authState = { user: null };

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a>
}));

vi.mock('../../services/api', () => ({
  createOrder: vi.fn(),
  checkServiceability: vi.fn(),
  createPaymentOrder: vi.fn(),
  verifyPayment: vi.fn(),
  getTimeSlots: vi.fn(),
  getSettings: vi.fn()
}));

vi.mock('../../context/CartContext', () => ({
  useCart: () => ({ ...cartState, removeFromCart: vi.fn(), updateQuantity: vi.fn(), clearCart: clearCartMock })
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => authState
}));

vi.mock('../../utils/useTimeSlots', () => ({
  useTimeSlots: () => ['10 AM - 12 PM', '12 PM - 2 PM', '4 PM - 6 PM']
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const { createOrder, checkServiceability, createPaymentOrder, getSettings } = await import('../../services/api');
const { default: Cart } = await import('./Cart.jsx');

const CART_ITEMS = [
  { product: 'p1', name: 'Rice', price: 100, quantity: 2, stock: 10, image: 'rice.jpg' }
];

const USER = {
  _id: 'u1',
  name: 'Test Customer',
  address: { lat: 18.5, lng: 73.9, street: 'MG Road', area: 'Pune', city: 'Pune', pincode: '411001' }
};

async function renderCart() {
  const utils = render(<Cart />);
  await screen.findByText('Shopping Cart (1 items)');
  return utils;
}

describe('Cart place-order duplicate protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cartState.items = [...CART_ITEMS];
    cartState.totalAmount = 200;
    authState.user = { ...USER };
    getSettings.mockResolvedValue({ data: { data: { isCashfreeEnabled: false, upiId: 'ganeshtrades@okicici', upiMerchantName: 'Ganesh Trades' } } });
    checkServiceability.mockResolvedValue({ data: { data: { serviceable: true, distance: 2, radius: 15 } } });
    createOrder.mockResolvedValue({ data: { data: { _id: 'o1', orderNumber: 'GT2026000001', finalAmount: 200 } } });
  });

  it('hides Online Payment Gateway when Cashfree is OFF and places manual UPI QR/ID order as pending', async () => {
    await renderCart();
    await waitFor(() => {
      expect(screen.getByText('ganeshtrades@okicici')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Online Payment Gateway/)).not.toBeInTheDocument();
    expect(screen.getByText(/UPI QR \/ UPI ID/)).toBeInTheDocument();
    expect(screen.getByText(/Cash on Delivery/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Place Order' }));

    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'upi' }));
      expect(clearCartMock).toHaveBeenCalled();
      expect(navigateMock).toHaveBeenCalledWith('/orders/o1');
    });
    expect(createPaymentOrder).not.toHaveBeenCalled();
  });

  it('clears the cart immediately once the order is created (online payment init fails when Cashfree is ON)', async () => {
    getSettings.mockResolvedValue({ data: { data: { isCashfreeEnabled: true } } });
    await renderCart();
    await screen.findByText(/Online Payment Gateway/);
    fireEvent.click(screen.getByRole('radio', { name: /Online Payment Gateway/ }));
    createPaymentOrder.mockRejectedValue({ response: { data: { message: 'gateway down' } } });

    fireEvent.click(screen.getByRole('button', { name: /Pay ₹200.00 Online/ }));

    await waitFor(() => {
      expect(clearCartMock).toHaveBeenCalled();
      expect(createOrder).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      // The user is routed to the created order (payment can be resumed there)
      // instead of being left on the cart to place a duplicate order.
      expect(navigateMock).toHaveBeenCalledWith('/orders/o1');
    });
    expect(toast.error).toHaveBeenCalled();
  });

  it('clears the cart and returns a duplicate-order-safe null cart even on payment success path (Cashfree ON)', async () => {
    getSettings.mockResolvedValue({ data: { data: { isCashfreeEnabled: true } } });
    await renderCart();
    await screen.findByText(/Online Payment Gateway/);
    fireEvent.click(screen.getByRole('radio', { name: /Online Payment Gateway/ }));
    createPaymentOrder.mockResolvedValue({ data: { data: { gatewayOrderId: 'order_x', paymentId: 'p1', amount: 200 } } });

    fireEvent.click(screen.getByRole('button', { name: /Pay ₹200.00 Online/ }));

    await waitFor(() => {
      expect(createPaymentOrder).toHaveBeenCalledWith({ orderId: 'o1', paymentMode: 'upi' });
      expect(clearCartMock).toHaveBeenCalled();
    });
    await screen.findByText('Ganesh Trades Gateway');
    // Cart stays empty while the modal is open — the order owns the items now.
    expect(cartState.items).toHaveLength(0);
  });

  it('navigates to the created order when the payment modal is closed (resume payment flow when Cashfree ON)', async () => {
    getSettings.mockResolvedValue({ data: { data: { isCashfreeEnabled: true } } });
    await renderCart();
    await screen.findByText(/Online Payment Gateway/);
    fireEvent.click(screen.getByRole('radio', { name: /Online Payment Gateway/ }));
    createPaymentOrder.mockResolvedValue({ data: { data: { gatewayOrderId: 'order_x', paymentId: 'p1', amount: 200 } } });

    fireEvent.click(screen.getByRole('button', { name: /Pay ₹200.00 Online/ }));
    await screen.findByText('Ganesh Trades Gateway');

    fireEvent.click(screen.getByRole('button', { name: /Cancel Transaction/ }));

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/orders/o1');
    });
    // A subsequent Place Order click cannot re-create the order because the
    // cart is empty (component now renders the empty-cart screen).
    expect(cartState.items).toHaveLength(0);
  });

  it('places a cash order, clears the cart and navigates to the order', async () => {
    await renderCart();
    fireEvent.click(screen.getByRole('radio', { name: /Cash on Delivery/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Place Order' }));

    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledTimes(1);
      expect(clearCartMock).toHaveBeenCalled();
      expect(navigateMock).toHaveBeenCalledWith('/orders/o1');
    });
    expect(createPaymentOrder).not.toHaveBeenCalled();
  });

  it('renders all accessible payment options and sub-modes when Cashfree is ON', async () => {
    getSettings.mockResolvedValue({ data: { data: { isCashfreeEnabled: true } } });
    await renderCart();
    await screen.findByText(/Online Payment Gateway/);
    expect(screen.getByText(/UPI QR \/ UPI ID/)).toBeInTheDocument();
    expect(screen.getByText(/Cash on Delivery/)).toBeInTheDocument();
    expect(screen.getByText(/Credit \(Khata Account\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Online Payment Gateway/ }));
    expect(screen.getByRole('button', { name: /UPI \/ GPay \/ PhonePe/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Debit Card/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Credit Card/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Net Banking/ })).toBeInTheDocument();

    // Switch to Khata Credit
    fireEvent.click(screen.getByRole('radio', { name: /Credit \(Khata Account\)/ }));
    expect(screen.getByRole('button', { name: 'Place Order' })).toBeInTheDocument();
  });

  it('renders a disabled button with clear feedback when schedule is incomplete', async () => {
    await renderCart();
    fireEvent.click(screen.getByRole('button', { name: /Schedule/ }));

    const btn = screen.getByRole('button', { name: 'Select Delivery Date & Time' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveClass('cursor-not-allowed');
  });

  it('renders out-of-range state when serviceability is false', async () => {
    checkServiceability.mockResolvedValueOnce({ data: { data: { serviceable: false, message: 'Too far away' } } });
    await renderCart();

    await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'Outside Delivery Area' });
      expect(btn).toBeDisabled();
      expect(btn).toHaveClass('bg-rose-600');
    });
  });

  it('renders a clean product image fallback for items without photos', async () => {
    cartState.items = [
      { product: 'p2', name: 'Dal', price: 65, quantity: 1, stock: 5, image: '' }
    ];
    await renderCart();
    expect(screen.getByTestId('product-image-fallback')).toBeInTheDocument();
  });

  it('sends loose cart lines as grams and fixed lines as unit quantity', async () => {
    cartState.items = [
      ...CART_ITEMS,
      {
        product: 'p2',
        name: 'Loose Rice',
        isLoose: true,
        pricePerKg: 100,
        price: 100,
        quantityGrams: 500,
        minOrderQtyGrams: 100,
        stockGrams: 5000,
        image: ''
      }
    ];
    cartState.totalAmount = 450;

    render(<Cart />);
    await screen.findByText('Shopping Cart (2 items)');
    fireEvent.click(screen.getByRole('radio', { name: /Cash on Delivery/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Place Order' }));

    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({
        items: [
          { product: 'p1', quantity: 2 },
          { product: 'p2', quantityGrams: 500 }
        ]
      }));
    });
  });

  it('disables Credit (Khata) option with reason when khataLocked is true while keeping Cash on Delivery active', async () => {
    authState.user = { ...USER, khataLocked: true, khataLockReason: 'Overdue balance' };
    await renderCart();

    expect(screen.getByText('Khata Locked')).toBeInTheDocument();
    expect(screen.getByText(/Overdue balance/)).toBeInTheDocument();

    const creditRadio = screen.getByRole('radio', { name: /Credit \(Khata Account\)/ });
    expect(creditRadio).toBeDisabled();

    // COD remains available
    const cashRadio = screen.getByRole('radio', { name: /Pay cash when order arrives/ });
    expect(cashRadio).not.toBeDisabled();
    fireEvent.click(cashRadio);
    fireEvent.click(screen.getByRole('button', { name: 'Place Order' }));

    await waitFor(() => {
      expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'cash' }));
    });
  });
});