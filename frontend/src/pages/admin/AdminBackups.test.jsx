import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getBackups: vi.fn(),
  triggerBackup: vi.fn(),
  restoreBackup: vi.fn(),
  downloadBackup: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: vi.fn(() => 'id'), success: vi.fn(), error: vi.fn() }
}));

const { getBackups } = await import('../../services/api');
const AdminBackups = (await import('./AdminBackups.jsx')).default;

describe('AdminBackups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads paginated backups and navigates across pages', async () => {
    getBackups
      .mockResolvedValueOnce({
        data: {
          data: [{ _id: 'b1', filename: 'backup-1.json', type: 'manual', size: 1024, status: 'completed', createdAt: '2026-04-01T10:00:00.000Z' }],
          pagination: { total: 30, page: 1, pages: 2 }
        }
      })
      .mockResolvedValue({
        data: {
          data: [{ _id: 'b2', filename: 'backup-2.json', type: 'scheduled', size: 2048, status: 'completed', createdAt: '2026-03-31T10:00:00.000Z' }],
          pagination: { total: 30, page: 2, pages: 2 }
        }
      });

    render(<AdminBackups />);
    expect(await screen.findByText('backup-1.json')).toBeInTheDocument();
    expect(getBackups).toHaveBeenCalledWith({ page: 1, limit: 20 });

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    await waitFor(() => {
      expect(getBackups).toHaveBeenLastCalledWith({ page: 2, limit: 20 });
    });
    expect(await screen.findByText('backup-2.json')).toBeInTheDocument();
  });
});
