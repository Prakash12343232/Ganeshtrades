import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import TurnstileWidget from './TurnstileWidget';

describe('TurnstileWidget', () => {
  const originalTurnstile = window.turnstile;

  beforeEach(() => {
    document.head.innerHTML = '';
  });

  afterEach(() => {
    window.turnstile = originalTurnstile;
  });

  it('renders nothing when no siteKey is configured', () => {
    const { container } = render(<TurnstileWidget siteKey="" onVerify={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Turnstile widget via window.turnstile.render when siteKey is provided', () => {
    const renderMock = vi.fn().mockImplementation((_el, opts) => {
      opts.callback('mock-turnstile-token');
      return 'widget-1';
    });
    const removeMock = vi.fn();
    window.turnstile = {
      render: renderMock,
      remove: removeMock,
      reset: vi.fn()
    };

    const onVerify = vi.fn();
    const { unmount } = render(<TurnstileWidget siteKey="0x4AAAAAAATestKey" onVerify={onVerify} />);

    expect(screen.getByTestId('turnstile-widget')).toBeInTheDocument();
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(onVerify).toHaveBeenCalledWith('mock-turnstile-token');

    unmount();
    expect(removeMock).toHaveBeenCalledWith('widget-1');
  });
});
