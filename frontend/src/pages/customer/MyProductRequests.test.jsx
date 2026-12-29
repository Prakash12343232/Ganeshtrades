import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...props }) => <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>
}));

const mockAuth = { user: { _id: 'u1', name: 'Customer', mobile: '9876543210', whatsappConsent: true } };

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mockAuth
}));

vi.mock('../../services/api', () => ({
  getMyProductRequests: vi.fn(),
  createProductRequest: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const { getMyProductRequests, createProductRequest } = await import('../../services/api');
const MyProductRequests = (await import('./MyProductRequests.jsx')).default;

describe('MyProductRequests page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getMyProductRequests.mockResolvedValue({
      data: {
        data: [
          {
            _id: 'r1',
            productName: 'Samrat Atta',
            brand: 'Samrat',
            packSize: '5kg',
            quantityRequested: 2,
            unit: 'packet',
            status: 'approved',
            availabilityText: 'Friday morning',
            whatsappConsent: true,
            notificationLog: { whatsappStatus: 'not_configured' },
            createdAt: '2026-04-01T10:00:00.000Z'
          },
          {
            _id: 'r2',
            productName: 'Old Candy',
            quantityRequested: 1,
            unit: 'box',
            status: 'rejected',
            rejectionReason: 'Discontinued',
            whatsappConsent: false,
            createdAt: '2026-03-30T10:00:00.000Z'
          }
        ]
      }
    });
    createProductRequest.mockResolvedValue({
      data: { data: { _id: 'r3', productName: 'Brown Rice', status: 'pending' } }
    });
  });

  it('renders customer product requests with approval ETA, rejection reason, and honest WhatsApp status', async () => {
    render(<MyProductRequests />);

    expect(await screen.findByText('Samrat Atta')).toBeInTheDocument();
    expect(screen.getByText(/Friday morning/)).toBeInTheDocument();
    expect(screen.getByText(/WhatsApp gateway not configured/i)).toBeInTheDocument();
    expect(screen.getByText('Old Candy')).toBeInTheDocument();
    expect(screen.getByText(/Discontinued/)).toBeInTheDocument();
  });

  it('opens Request Product modal and submits a new product request', async () => {
    render(<MyProductRequests />);
    await screen.findByText('Samrat Atta');

    fireEvent.click(screen.getByRole('button', { name: /Request Product/i }));
    fireEvent.change(screen.getByPlaceholderText(/Samrat Atta/i), { target: { value: 'Brown Rice' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit Request/i }));

    await waitFor(() => {
      expect(createProductRequest).toHaveBeenCalledWith(expect.objectContaining({
        productName: 'Brown Rice',
        whatsappConsent: true
      }));
    });
  });

  it('paginates customer product requests when multiple pages exist', async () => {
    getMyProductRequests
      .mockResolvedValueOnce({
        data: {
          data: [{ _id: 'r1', productName: 'Samrat Atta', quantityRequested: 2, unit: 'packet', status: 'pending', createdAt: '2026-04-01T10:00:00.000Z' }],
          pagination: { total: 30, page: 1, pages: 2 }
        }
      })
      .mockResolvedValue({
        data: {
          data: [{ _id: 'r9', productName: 'Moong Dal', quantityRequested: 1, unit: 'kg', status: 'pending', createdAt: '2026-04-01T10:00:00.000Z' }],
          pagination: { total: 30, page: 2, pages: 2 }
        }
      });

    render(<MyProductRequests />);
    await screen.findByText('Samrat Atta');

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    await waitFor(() => {
      expect(getMyProductRequests).toHaveBeenLastCalledWith({ page: 2, limit: 20 });
    });
    expect(await screen.findByText('Moong Dal')).toBeInTheDocument();
  });
});
