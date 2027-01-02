import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getProductRequests: vi.fn(),
  approveProductRequest: vi.fn(),
  rejectProductRequest: vi.fn(),
  fulfillProductRequest: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const {
  getProductRequests,
  approveProductRequest,
  rejectProductRequest
} = await import('../../services/api');
const AdminProductRequests = (await import('./AdminProductRequests.jsx')).default;

const sampleResponse = {
  data: {
    data: [
      {
        _id: 'req1',
        productName: 'Samrat Atta',
        brand: 'Samrat',
        packSize: '5kg',
        quantityRequested: 5,
        unit: 'packet',
        status: 'pending',
        whatsappConsent: true,
        user: { name: 'Ravi Kumar', mobile: '9876543210' },
        notificationLog: { whatsappStatus: 'not_attempted' }
      }
    ],
    groupedSummary: [
      {
        normalizedKey: 'samrat atta 5kg',
        sampleName: 'Samrat Atta',
        brand: 'Samrat',
        packSize: '5kg',
        totalRequests: 3,
        pendingRequests: 2,
        totalQuantityRequested: 12,
        uniqueCustomerCount: 2,
        latestRequestAt: '2026-04-01T10:00:00.000Z'
      }
    ],
    counts: { pending: 1, approved: 0, rejected: 0, fulfilled: 0 },
    pagination: { total: 1, page: 1, pages: 1 }
  }
};

describe('AdminProductRequests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProductRequests.mockResolvedValue(sampleResponse);
    approveProductRequest.mockResolvedValue({
      data: { approvedCount: 1, notificationResults: [{ whatsapp: { status: 'not_configured' } }] }
    });
    rejectProductRequest.mockResolvedValue({ data: { rejectedCount: 1 } });
  });

  it('renders requests, switches to Grouped Demand view, and approves with ETA', async () => {
    render(<AdminProductRequests />);

    expect(await screen.findByText('Samrat Atta')).toBeInTheDocument();
    expect(screen.getByText(/Ravi Kumar/)).toBeInTheDocument();

    // Switch to Grouped Demand view
    fireEvent.click(screen.getByRole('button', { name: /Grouped Demand/i }));
    expect(await screen.findByText(/Duplicate-Grouped Product Demand/i)).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();

    // Back to All Requests and Approve
    fireEvent.click(screen.getByRole('button', { name: /All Requests/i }));
    fireEvent.click(screen.getByRole('button', { name: /Approve & Set ETA/i }));

    fireEvent.change(screen.getByPlaceholderText(/Available by Friday morning/i), {
      target: { value: 'In 2 days' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Approve & Notify/i }));

    await waitFor(() => {
      expect(approveProductRequest).toHaveBeenCalledWith(
        'req1',
        expect.objectContaining({ availabilityText: 'In 2 days', approveGroup: true })
      );
    });
  });

  it('allows rejecting a pending product request with reason', async () => {
    render(<AdminProductRequests />);
    await screen.findByText('Samrat Atta');

    fireEvent.click(screen.getByRole('button', { name: /^Reject$/i }));
    fireEvent.change(screen.getByPlaceholderText(/Discontinued by manufacturer/i), {
      target: { value: 'Out of season' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Reject/i }));

    await waitFor(() => {
      expect(rejectProductRequest).toHaveBeenCalledWith(
        'req1',
        expect.objectContaining({ rejectionReason: 'Out of season' })
      );
    });
  });
});
