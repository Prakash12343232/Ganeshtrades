import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/api', () => ({
  getFeaturedProducts: vi.fn(),
  getProducts: vi.fn(),
  getCategories: vi.fn()
}));

vi.mock('../../context/CartContext', () => ({
  useCart: () => ({ addToCart: vi.fn() })
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: null })
}));

const { getFeaturedProducts, getProducts, getCategories } = await import('../../services/api');
const Home = (await import('./Home.jsx')).default;

describe('Home Skeleton & Empty States', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders category and product grid skeletons while loading, then renders EmptyStates when empty', async () => {
    let resolveFeatured;
    let resolveCategories;
    getFeaturedProducts.mockImplementation(() => new Promise(res => { resolveFeatured = res; }));
    getProducts.mockResolvedValue({ data: { data: [] } });
    getCategories.mockImplementation(() => new Promise(res => { resolveCategories = res; }));

    const { container } = render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>
    );

    expect(screen.getByLabelText('Loading categories')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading products')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-testid="product-skeleton"]').length).toBeGreaterThan(0);

    resolveFeatured({ data: { data: [] } });
    resolveCategories({ data: { data: [] } });

    expect(await screen.findByText('Fresh catalog arriving soon')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse All Products' })).toHaveAttribute('href', '/products');
    expect(screen.queryByLabelText('Loading categories')).not.toBeInTheDocument();
  });
});
