import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getWorkerMe: vi.fn()
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      name: 'Raju Delivery',
      mobile: '9876543210',
      avatar: 'https://example.com/avatar.webp'
    }
  })
}));

const { getWorkerMe } = await import('../../services/api');
const WorkerProfile = (await import('./WorkerProfile.jsx')).default;

describe('WorkerProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getWorkerMe.mockResolvedValue({
      data: {
        data: {
          profile: {
            category: 'delivery',
            engagementType: 'internal'
          }
        }
      }
    });
  });

  it('lazy-loads the worker avatar image', async () => {
    render(<WorkerProfile />);
    const img = await screen.findByRole('img', { name: 'Avatar' });
    expect(img).toHaveAttribute('loading', 'lazy');
  });
});
