import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  scanSupplierBill: vi.fn(),
  getSupplierBills: vi.fn(),
  getSupplierBill: vi.fn(),
  approveSupplierBill: vi.fn(),
  rejectSupplierBill: vi.fn(),
  getSuppliers: vi.fn(),
  getProducts: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const {
  scanSupplierBill,
  getSupplierBills,
  getSupplierBill,
  approveSupplierBill,
  getSuppliers,
  getProducts
} = await import('../../services/api');
const toast = (await import('react-hot-toast')).default;
const AdminBillScanner = (await import('./AdminBillScanner.jsx')).default;

const pendingBill = {
  _id: 'b1',
  fileName: 'inv-101.png',
  invoiceNumber: 'INV-101',
  supplierNameExtracted: 'Mahalaxmi Traders',
  totalBillAmount: 2400,
  status: 'pending_review',
  extractionStatus: 'needs_review',
  createdAt: '2026-04-01T10:00:00.000Z',
  items: [
    {
      lineIndex: 1,
      rawName: 'Fortune Mustard Oil 1L',
      brand: 'Fortune',
      unit: 'l',
      quantityPurchased: 10,
      purchasePrice: 140,
      mrp: 195,
      gstPercent: 5,
      suggestedSellingPrice: 185,
      matchStatus: 'matched',
      matchConfidence: 95,
      matchedProduct: 'p1',
      candidateMatches: [{ product: 'p1', name: 'Fortune Mustard Oil 1L', score: 95, stock: 5, price: 175 }],
      recommendedAction: 'restock',
      approvePriceUpdate: false
    },
    {
      lineIndex: 2,
      rawName: 'MTR Garam Masala',
      unit: 'packet',
      quantityPurchased: 12,
      purchasePrice: 60,
      mrp: 85,
      suggestedSellingPrice: 80,
      matchStatus: 'new',
      recommendedAction: 'create_new',
      imageSearch: { found: false, manualImageRequired: true }
    }
  ]
};

describe('AdminBillScanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSuppliers.mockResolvedValue({ data: { data: [{ _id: 's1', name: 'Mahalaxmi Traders' }] } });
    getProducts.mockResolvedValue({ data: { data: [{ _id: 'p1', name: 'Fortune Mustard Oil 1L', stock: 5, price: 175 }] } });
    getSupplierBills.mockResolvedValue({ data: { data: [pendingBill] } });
    getSupplierBill.mockResolvedValue({ data: { data: pendingBill } });
    approveSupplierBill.mockResolvedValue({
      data: {
        data: {
          ...pendingBill,
          status: 'approved',
          approvalSummary: { restockedCount: 1, createdCount: 1, priceUpdatedCount: 0 }
        }
      }
    });
  });

  it('loads scanned bill history, opens review workspace with Photo not found (optional) & default price protection, and commits on admin approval', async () => {
    render(<AdminBillScanner />);

    expect(await screen.findByText('Inv #INV-101')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Review & Approve/i }));

    expect(await screen.findByText('Fortune Mustard Oil 1L')).toBeInTheDocument();
    expect(screen.getByText('MTR Garam Masala')).toBeInTheDocument();
    expect(screen.getByText(/Photo not found \(optional\)/i)).toBeInTheDocument();

    // Price update checkbox MUST start unchecked to protect existing prices
    const priceCheckbox = screen.getByRole('checkbox', { name: /Approve Price Update/i });
    expect(priceCheckbox).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Update Inventory/i }));

    await waitFor(() => {
      expect(approveSupplierBill).toHaveBeenCalledWith(
        'b1',
        expect.objectContaining({
          invoiceNumber: 'INV-101',
          items: expect.arrayContaining([
            expect.objectContaining({ rawName: 'Fortune Mustard Oil 1L', approvePriceUpdate: false }),
            expect.objectContaining({ rawName: 'MTR Garam Masala', recommendedAction: 'create_new' })
          ])
        })
      );
    });
  });

  it('previews a Google image candidate but only attaches after a deliberate selection', async () => {
    const suggestion = 'https://cdn.example.com/masala.jpg';
    const bill = {
      ...pendingBill,
      items: [pendingBill.items[0], {
        ...pendingBill.items[1],
        imageSearch: {
          found: false, source: 'google_images', suggestedImageUrl: suggestion,
          candidateTitle: 'MTR Garam Masala 100g', sourcePage: 'https://www.example.com/masala'
        }
      }]
    };
    getSupplierBill.mockResolvedValue({ data: { data: bill } });
    render(<AdminBillScanner />);
    fireEvent.click(await screen.findByRole('button', { name: /Review & Approve/i }));
    expect(await screen.findByAltText('Suggested product photo')).toHaveAttribute('src', suggestion);
    expect(screen.getByRole('link', { name: 'View source' })).toHaveAttribute('href', 'https://www.example.com/masala');
    expect(screen.getByPlaceholderText(/Optional: auto photos/)).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Use photo' }));
    expect(screen.getByPlaceholderText(/Optional: auto photos/)).toHaveValue(suggestion);
    fireEvent.click(screen.getByRole('button', { name: /Approve & Update Inventory/i }));
    await waitFor(() => expect(approveSupplierBill).toHaveBeenCalledWith('b1', expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ rawName: 'MTR Garam Masala', customImageUrl: suggestion })])
    })));
  });

  it('sanitizes raw JSON OCR errors, preserves the selected file on failure, and supports one-tap Retry Scan', async () => {
    const raw503 = 'AI OCR provider error (HTTP 503): {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}';
    scanSupplierBill
      .mockResolvedValueOnce({
        data: {
          data: {
            _id: 'b_fail',
            fileName: 'bill.jpg',
            status: 'failed',
            extractionStatus: 'failed',
            extractionError: raw503,
            items: []
          }
        }
      })
      .mockResolvedValueOnce({
        data: {
          data: {
            ...pendingBill,
            _id: 'b_ok',
            status: 'pending_review',
            extractionStatus: 'parsed'
          }
        }
      });

    const { container } = render(<AdminBillScanner />);
    expect(await screen.findByText('Inv #INV-101')).toBeInTheDocument();

    const fileInput = container.querySelector('input[type="file"]');
    const billFile = new File(['dummy-image'], 'bill.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [billFile] } });

    fireEvent.click(screen.getByRole('button', { name: /Scan Supplier Bill/i }));

    expect(await screen.findByText(/AI Extraction Failed/i)).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith(
      'AI OCR provider error (HTTP 503): This model is currently experiencing high demand.',
      { id: 'supplier-bill-scan-error' }
    );

    const retryBtn = screen.getByRole('button', { name: /Retry Scan/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(scanSupplierBill).toHaveBeenCalledTimes(2);
      expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Bill scanned/i));
    });
  });
});
