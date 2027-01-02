import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { AuthProvider, useAuth } from './AuthContext';
import * as api from '../services/api';

vi.mock('../services/api', () => ({
  getMe: vi.fn(),
  refreshSession: vi.fn(),
  logout: vi.fn()
}));

function TestConsumer() {
  const { user, loading, loginUser, logout } = useAuth();
  return (
    <div>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="user">{user ? user.name : 'anonymous'}</span>
      <button onClick={() => loginUser({ id: 'u1', name: 'Asha', role: 'customer' }, 'tok-1')}>
        SignIn
      </button>
      <button onClick={() => logout()}>SignOut</button>
    </div>
  );
}

describe('AuthContext session restoration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('does not call refreshSession or getMe for anonymous visitors with no prior session', async () => {
    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('user').textContent).toBe('anonymous');
    expect(api.refreshSession).not.toHaveBeenCalled();
    expect(api.getMe).not.toHaveBeenCalled();
  });

  it('restores a session across tabs via refreshSession when gt_has_session is set', async () => {
    localStorage.setItem('gt_has_session', '1');
    vi.mocked(api.refreshSession).mockResolvedValue('restored-token');
    vi.mocked(api.getMe).mockResolvedValue({
      data: { user: { _id: 'u2', name: 'Ramesh', role: 'customer' } }
    });

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    expect(api.refreshSession).toHaveBeenCalledTimes(1);
    expect(api.getMe).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('user').textContent).toBe('Ramesh');
  });

  it('sets gt_has_session on loginUser and clears it on logout', async () => {
    vi.mocked(api.logout).mockResolvedValue({ data: { success: true } });

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));

    fireEvent.click(screen.getByText('SignIn'));
    expect(localStorage.getItem('gt_has_session')).toBe('1');
    expect(sessionStorage.getItem('gt_token')).toBe('tok-1');
    expect(screen.getByTestId('user').textContent).toBe('Asha');

    fireEvent.click(screen.getByText('SignOut'));
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('anonymous'));
    expect(localStorage.getItem('gt_has_session')).toBeNull();
    expect(sessionStorage.getItem('gt_token')).toBeNull();
  });

  it('clears stale gt_has_session if refreshSession fails', async () => {
    localStorage.setItem('gt_has_session', '1');
    vi.mocked(api.refreshSession).mockRejectedValue(new Error('Session expired'));

    render(
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(localStorage.getItem('gt_has_session')).toBeNull();
    expect(screen.getByTestId('user').textContent).toBe('anonymous');
  });
});
