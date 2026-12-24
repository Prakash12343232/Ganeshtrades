import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getUsers: vi.fn(),
  createSettlement: vi.fn(),
  getKhataCustomers: vi.fn(),
  lockCustomerKhata: vi.fn(),
  unlockCustomerKhata: vi.fn(),
  getKhataHistory: vi.fn(),
  getKhataTransactions: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const {
  getUsers,
  createSettlement,
  getKhataCustomers,
  lockCustomerKhata,
  getKhataTransactions
} = await import('../../services/api');
const AdminCredit = (await import('./AdminCredit.jsx')).default;

const creditCustomers = [
  { _id: 'u1', name: 'Ravi Kumar', mobile: '9876543210', customerType: 'hotel', creditBalance: 500, creditLimit: 2000, isActive: true, khataLocked: false },
  { _id: 'u2', name: 'Sita Devi', mobile: '9123456789', customerType: 'public', creditBalance: 0, creditLimit: 1000, isActive: true, khataLocked: false }
];

describe('AdminCredit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getUsers.mockResolvedValue({ data: { data: creditCustomers, pagination: { total: 2, page: 1, pages: 1 } } });
    createSettlement.mockResolvedValue({ data: { success: true } });
    getKhataCustomers.mockResolvedValue({
      data: {
        data: creditCustomers,
        summary: { totalCustomers: 2, lockedCount: 0, totalCreditBalance: 500, totalPendingAmount: 0 },
        pagination: { total: 2, page: 1, pages: 1 }
      }
    });
    lockCustomerKhata.mockResolvedValue({ data: { success: true } });
    getKhataTransactions.mockResolvedValue({ data: { data: { transactions: [], auditLogs: [] } } });
  });

  it('fetches the first page of credit users with the server-side hasCredit filter', async () => {
    render(<AdminCredit />);

    await screen.findByText('Ravi Kumar');

    expect(getUsers).toHaveBeenCalledWith({ page: 1, limit: 20, hasCredit: true });
    expect(screen.getByText('Sita Devi')).toBeInTheDocument();
  });

  it('fetches page 2 when a pager page is clicked', async () => {
    getUsers
      .mockResolvedValueOnce({ data: { data: creditCustomers, pagination: { total: 45, page: 1, pages: 3 } } })
      .mockResolvedValue({ data: { data: creditCustomers, pagination: { total: 45, page: 2, pages: 3 } } });

    render(<AdminCredit />);
    await screen.findByText('Ravi Kumar');

    fireEvent.click(screen.getByRole('button', { name: '2' }));

    await waitFor(() => {
      expect(getUsers).toHaveBeenLastCalledWith({ page: 2, limit: 20, hasCredit: true });
    });
  });

  it('records a khata settlement and refetches the current page', async () => {
    render(<AdminCredit />);
    await screen.findByText('Ravi Kumar');

    fireEvent.click(screen.getAllByRole('button', { name: /Settle Payment/ })[0]);
    await screen.findByText('Settle Khata - Ravi Kumar');

    fireEvent.click(screen.getByRole('button', { name: 'Record Payment' }));

    await waitFor(() => {
      expect(createSettlement).toHaveBeenCalledWith({ userId: 'u1', amount: 500, paymentMethod: 'cash' });
    });
    expect(getUsers).toHaveBeenCalledTimes(2);
  });

  it('allows locking a customer Khata from Customer Khata Control tab', async () => {
    render(<AdminCredit />);
    await screen.findByText('Ravi Kumar');

    fireEvent.click(screen.getByRole('button', { name: /Customer Khata Control/i }));
    await waitFor(() => expect(getKhataCustomers).toHaveBeenCalled());

    const lockButtons = await screen.findAllByRole('button', { name: /^Lock$/i });
    fireEvent.click(lockButtons[0]);

    const reasonInput = await screen.findByPlaceholderText(/Overdue monthly balance/i);
    fireEvent.change(reasonInput, { target: { value: 'Overdue balance 45 days' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Lock/i }));

    await waitFor(() => {
      expect(lockCustomerKhata).toHaveBeenCalledWith('u1', { reason: 'Overdue balance 45 days' });
    });
  });

  it('requires a valid unlock reason (3-500 chars) before unlocking Khata', async () => {
    const { unlockCustomerKhata } = await import('../../services/api');
    const toast = (await import('react-hot-toast')).default;
    unlockCustomerKhata.mockResolvedValue({ data: { success: true } });
    getUsers.mockResolvedValue({
      data: {
        data: [{ ...creditCustomers[0], khataLocked: true, khataLockReason: 'Overdue balance' }],
        pagination: { total: 1, page: 1, pages: 1 }
      }
    });

    render(<AdminCredit />);
    await screen.findByText('Ravi Kumar');

    fireEvent.click(screen.getByRole('button', { name: /Unlock Khata/i }));
    const reasonInput = await screen.findByPlaceholderText(/Partial payment received/i);
    expect(reasonInput).toBeRequired();

    // Short (<3 chars) reason must not call unlock API
    fireEvent.change(reasonInput, { target: { value: 'ok' } });
    fireEvent.submit(reasonInput.closest('form'));
    expect(unlockCustomerKhata).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/3 to 500 characters/i));

    // Valid reason unlocks Khata
    fireEvent.change(reasonInput, { target: { value: 'Cleared overdue invoice #12' } });
    fireEvent.submit(reasonInput.closest('form'));
    await waitFor(() => {
      expect(unlockCustomerKhata).toHaveBeenCalledWith('u1', { reason: 'Cleared overdue invoice #12' });
    });
  });
});