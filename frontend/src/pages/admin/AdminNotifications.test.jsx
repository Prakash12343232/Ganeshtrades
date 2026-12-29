import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/api', () => ({
  getNotifications: vi.fn(),
  createNotification: vi.fn(),
  deleteNotification: vi.fn(),
  clearReadNotifications: vi.fn(),
  markAllRead: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: vi.fn(), error: vi.fn() }
}));

const { getNotifications, deleteNotification, markAllRead } = await import('../../services/api');
const toast = (await import('react-hot-toast')).default;
const AdminNotifications = (await import('./AdminNotifications.jsx')).default;

describe('AdminNotifications UX & Optimistic Updates', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shows card-list skeleton while loading and EmptyState when empty', async () => {
    let resolveFetch;
    getNotifications.mockImplementation(() => new Promise(res => { resolveFetch = res; }));

    render(
      <MemoryRouter>
        <AdminNotifications />
      </MemoryRouter>
    );

    expect(screen.getByTestId('card-list-skeleton')).toBeInTheDocument();

    resolveFetch({ data: { data: [], pagination: { page: 1, pages: 1 } } });
    expect(await screen.findByText('No notifications')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send New Notification' })).toBeInTheDocument();
  });

  it('optimistically deletes a notification and rolls back on API failure', async () => {
    getNotifications.mockResolvedValue({
      data: {
        data: [
          {
            _id: 'n1',
            title: 'Price Alert',
            message: 'Mustard oil updated',
            type: 'general',
            isRead: false,
            createdAt: '2026-01-01T10:00:00.000Z'
          }
        ],
        pagination: { page: 1, pages: 1 }
      }
    });
    deleteNotification.mockRejectedValueOnce(new Error('Server error'));

    render(
      <MemoryRouter>
        <AdminNotifications />
      </MemoryRouter>
    );

    expect(await screen.findByText('Price Alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));

    // Rolled back after rejection + error toast surfaced
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to delete notification');
    });
    expect(screen.getByText('Price Alert')).toBeInTheDocument();
  });

  it('optimistically marks all notifications read immediately', async () => {
    getNotifications.mockResolvedValue({
      data: {
        data: [
          {
            _id: 'n1',
            title: 'Order Alert',
            message: 'New order placed',
            type: 'order',
            isRead: false,
            createdAt: '2026-01-01T10:00:00.000Z'
          }
        ],
        pagination: { page: 1, pages: 1 }
      }
    });
    markAllRead.mockResolvedValueOnce({ data: { success: true } });

    render(
      <MemoryRouter>
        <AdminNotifications />
      </MemoryRouter>
    );

    expect(await screen.findByText('Order Alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark All Read' }));

    await waitFor(() => {
      expect(markAllRead).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith('All marked as read');
    });
  });
});
