import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getStaff: vi.fn(),
  createStaff: vi.fn(),
  updateStaff: vi.fn(),
  getPartners: vi.fn(),
  createPartner: vi.fn(),
  updatePartner: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const { getStaff, getPartners } = await import('../../services/api');
const AdminStaff = (await import('./AdminStaff.jsx')).default;

describe('AdminStaff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('paginates staff members and delivery partners tabs', async () => {
    getStaff
      .mockResolvedValueOnce({
        data: {
          data: [{ _id: 'st1', user: { name: 'Raju Rider', mobile: '9876500001' }, category: 'delivery', engagementType: 'internal', isActive: true }],
          pagination: { total: 25, page: 1, pages: 2 }
        }
      })
      .mockResolvedValue({
        data: {
          data: [{ _id: 'st2', user: { name: 'Vikram Helper', mobile: '9876500002' }, category: 'shop', engagementType: 'internal', isActive: true }],
          pagination: { total: 25, page: 2, pages: 2 }
        }
      });

    getPartners
      .mockResolvedValueOnce({
        data: {
          data: [{ _id: 'pt1', name: 'FastLogix', mobile: '9800000001', isActive: true }],
          pagination: { total: 25, page: 1, pages: 2 }
        }
      })
      .mockResolvedValue({
        data: {
          data: [{ _id: 'pt2', name: 'QuickCargo', mobile: '9800000002', isActive: true }],
          pagination: { total: 25, page: 2, pages: 2 }
        }
      });

    render(<AdminStaff />);
    expect(await screen.findByText('Raju Rider')).toBeInTheDocument();
    expect(getStaff).toHaveBeenCalledWith({ page: 1, limit: 20 });

    fireEvent.click(screen.getByRole('button', { name: 'Next staff page' }));
    await waitFor(() => {
      expect(getStaff).toHaveBeenLastCalledWith({ page: 2, limit: 20 });
    });
    expect(await screen.findByText('Vikram Helper')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Delivery Partners/i }));
    expect(await screen.findByText('FastLogix')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next partners page' }));
    await waitFor(() => {
      expect(getPartners).toHaveBeenLastCalledWith({ page: 2, limit: 20 });
    });
    expect(await screen.findByText('QuickCargo')).toBeInTheDocument();
  });
});
