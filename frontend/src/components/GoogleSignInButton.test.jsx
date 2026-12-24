import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import GoogleSignInButton from './GoogleSignInButton';
import * as api from '../services/api';

vi.mock('../services/api', () => ({
  getGoogleConfig: vi.fn(),
  googleLogin: vi.fn(),
  googleLink: vi.fn()
}));

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn()
  }
}));

describe('GoogleSignInButton styling and GIS behavior', () => {
  let renderButtonSpy;
  let initializeSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.className = 'dark theme-midnight';
    vi.mocked(api.getGoogleConfig).mockResolvedValue({
      data: { configured: true, clientId: 'test-client.apps.googleusercontent.com' }
    });
    renderButtonSpy = vi.fn();
    initializeSpy = vi.fn();
    window.google = {
      accounts: {
        id: {
          initialize: initializeSpy,
          renderButton: renderButtonSpy,
          prompt: vi.fn()
        }
      }
    };
  });

  afterEach(() => {
    delete window.google;
    document.documentElement.className = '';
  });

  it('uses light colorScheme on GIS iframe container and rectangular theme-aware GIS config', async () => {
    const { container } = render(<GoogleSignInButton onSuccess={vi.fn()} />);

    await waitFor(() => {
      expect(renderButtonSpy).toHaveBeenCalled();
      expect(screen.queryByText(/setup pending/i)).not.toBeInTheDocument();
    });

    const gisHost = container.querySelector('.rounded-xl.overflow-hidden');
    expect(gisHost).not.toBeNull();
    expect(gisHost.style.colorScheme).toBe('light');

    const [, opts] = renderButtonSpy.mock.calls[0];
    expect(opts.shape).toBe('rectangular');
    expect(opts.theme).toBe('filled_black');
    expect(opts.width).toBeGreaterThanOrEqual(220);
    expect(opts.width).toBeLessThanOrEqual(380);
  });

  it('switches GIS button theme to outline when a light theme is active', async () => {
    document.documentElement.className = 'light theme-fresh';
    render(<GoogleSignInButton onSuccess={vi.fn()} />);

    await waitFor(() => {
      expect(renderButtonSpy).toHaveBeenCalled();
      expect(screen.queryByText(/setup pending/i)).not.toBeInTheDocument();
    });

    const [, opts] = renderButtonSpy.mock.calls[0];
    expect(opts.theme).toBe('outline');
  });

  it('submits credential token to googleLogin and triggers onSuccess', async () => {
    const onSuccess = vi.fn();
    vi.mocked(api.googleLogin).mockResolvedValue({
      data: { success: true, token: 'jwt-123', user: { id: 'u1', role: 'customer' } }
    });

    render(<GoogleSignInButton onSuccess={onSuccess} />);
    await waitFor(() => {
      expect(initializeSpy).toHaveBeenCalled();
      expect(screen.queryByText(/setup pending/i)).not.toBeInTheDocument();
    });

    const { callback } = initializeSpy.mock.calls[0][0];
    await act(async () => {
      await callback({ credential: 'google-id-token-xyz' });
    });

    expect(api.googleLogin).toHaveBeenCalledWith({ credential: 'google-id-token-xyz' });
    expect(onSuccess).toHaveBeenCalledWith({
      success: true,
      token: 'jwt-123',
      user: { id: 'u1', role: 'customer' }
    });
  });
});
