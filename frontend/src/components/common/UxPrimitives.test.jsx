import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';
import {
  SkeletonBox,
  ProductCardSkeleton,
  ProductGridSkeleton,
  CategoryGridSkeleton,
  StatGridSkeleton,
  TableSkeleton,
  CardListSkeleton,
  DetailPageSkeleton,
  DashboardSkeleton,
  AppShellSkeleton
} from './Skeleton';
import EmptyState from './EmptyState';
import PageTransition from './PageTransition';

function TransitionHarness() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/next')}>Go Next</button>
      <PageTransition>
        <Routes>
          <Route path="/" element={<p>First View</p>} />
          <Route path="/next" element={<p>Second View</p>} />
        </Routes>
      </PageTransition>
    </>
  );
}

describe('UX Primitives (Skeleton, EmptyState, PageTransition, Reduced Motion)', () => {
  it('renders accessible skeleton variants for grids, tables, cards, detail, dashboard, and app shell', () => {
    const { container } = render(
      <div>
        <SkeletonBox className="h-4 w-24" />
        <ProductCardSkeleton />
        <ProductGridSkeleton count={2} />
        <CategoryGridSkeleton count={3} />
        <StatGridSkeleton count={2} variant="light" />
        <TableSkeleton rows={3} cols={4} variant="light" />
        <CardListSkeleton count={2} />
        <DetailPageSkeleton />
        <DashboardSkeleton />
        <AppShellSkeleton />
      </div>
    );

    expect(container.querySelectorAll('[data-testid="product-skeleton"]')).toHaveLength(3);
    const tables = screen.getAllByTestId('table-skeleton');
    expect(tables).toHaveLength(2);
    tables.forEach(el => expect(el).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByTestId('card-list-skeleton')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('detail-skeleton')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('dashboard-skeleton')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('app-loading-skeleton')).toHaveAttribute('aria-busy', 'true');
  });

  it('renders EmptyState with Link primary action and button secondaryAction', () => {
    const onRetry = vi.fn();
    render(
      <MemoryRouter>
        <EmptyState
          icon="🛒"
          title="Nothing here yet"
          description="Try adding an item or refreshing."
          action={{ label: 'Browse Products', to: '/products' }}
          secondaryAction={{ label: 'Refresh', onClick: onRetry }}
        />
      </MemoryRouter>
    );

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    expect(screen.getByText('Try adding an item or refreshing.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse Products' })).toHaveAttribute('href', '/products');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('wraps route content in PageTransition and updates transition container on navigation', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <TransitionHarness />
      </MemoryRouter>
    );

    const firstWrapper = screen.getByText('First View').closest('.gt-page-transition');
    expect(firstWrapper).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Go Next' }));
    const secondWrapper = screen.getByText('Second View').closest('.gt-page-transition');
    expect(secondWrapper).toBeInTheDocument();
  });

  it('includes prefers-reduced-motion rules disabling transitions and animations in index.css', () => {
    const cssPath = path.resolve(process.cwd(), 'src/index.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('.gt-page-transition');
    expect(css).toContain('animation: none !important;');
    expect(css).toContain('scroll-behavior: auto !important;');
  });
});
