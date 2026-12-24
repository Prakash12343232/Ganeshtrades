import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminGrahak from './AdminGrahak';

vi.mock('../../services/api', () => ({
  getGrahakStatus: vi.fn(),
  getGrahakSettings: vi.fn(),
  getGrahakRuns: vi.fn(),
  getGrahakRun: vi.fn(),
  getGrahakPersonas: vi.fn(),
  startGrahakRun: vi.fn(),
  pauseGrahakRun: vi.fn(),
  resumeGrahakRun: vi.fn(),
  cancelGrahakRun: vi.fn(),
  exportGrahakReport: vi.fn()
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }) => <div data-testid="chart-container">{children}</div>,
  BarChart: ({ children }) => <div>{children}</div>,
  Bar: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
  Legend: () => null,
  PieChart: ({ children }) => <div>{children}</div>,
  Pie: ({ children }) => <div>{children}</div>,
  Cell: () => null
}));

import * as api from '../../services/api';

describe('AdminGrahak Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getGrahakStatus.mockResolvedValue({
      data: {
        data: {
          readOnlyEnforced: true,
          activeRun: null,
          lastCompletedRun: { runId: 'GRH-001' },
          aiProvider: { configured: false, model: 'openrouter/free' }
        }
      }
    });
    api.getGrahakSettings.mockResolvedValue({
      data: {
        data: {
          safety: { readOnly: true, simulationLimit: 100, maxConcurrency: 3, requestTimeoutMs: 10000, allowedHosts: ['ganeshtrades.vercel.app'] },
          aiProvider: { provider: 'openrouter', model: 'openrouter/free', apiKeyPresent: false },
          browserCapabilities: { driver: 'http_read_only_fallback', note: 'Playwright not installed.' },
          analytics: { configured: false, note: 'Optional Clarity.' },
          scoring: { defaultWeights: { pricingClarity: 0.18 }, weightLabels: { pricingClarity: 'Pricing Clarity' } },
          segments: [{ key: 'retail', code: 'A', label: 'Retail Customers', count: 20, mappedCustomerType: 'public' }]
        }
      }
    });
    api.getGrahakRuns.mockResolvedValue({
      data: {
        data: [{
          runId: 'GRH-001',
          status: 'completed',
          mode: 'offline',
          seed: 'ganesh-trades-2026',
          overallScores: { overallUxScore: 76.4, simulatedPurchaseIntention: 68.5 }
        }]
      }
    });
    api.getGrahakPersonas.mockResolvedValue({
      data: {
        data: {
          personas: [{
            customerId: 'GRAHAK-001',
            name: 'Aarav Patil',
            segment: 'retail',
            segmentLabel: 'Retail Customers',
            ageGroup: '25-34',
            locality: 'Kharadi',
            distanceFromShopKm: 1.8,
            withinDefaultRadius: true,
            budget: 900,
            deviceType: 'mobile',
            shoppingObjective: 'Buy daily cooking essentials',
            preferredProducts: ['Toor Dal'],
            quantityPreferences: ['250g', '500g'],
            purchaseDecision: 'would_purchase'
          }],
          segmentSummary: [{ key: 'retail', label: 'Retail Customers', count: 20, avgBudget: 950, mappedCustomerType: 'public' }]
        }
      }
    });
    api.getGrahakRun.mockResolvedValue({
      data: {
        data: {
          runId: 'GRH-001',
          status: 'completed',
          mode: 'offline',
          seed: 'ganesh-trades-2026',
          personaLimit: 100,
          progress: { completed: 100, total: 100, percentage: 100 },
          personas: [{
            customerId: 'GRAHAK-001',
            name: 'Aarav Patil',
            segment: 'retail',
            segmentLabel: 'Retail Customers',
            ageGroup: '25-34',
            locality: 'Kharadi',
            distanceFromShopKm: 1.8,
            withinDefaultRadius: true,
            budget: 900,
            deviceType: 'mobile',
            shoppingObjective: 'Buy daily cooking essentials',
            preferredProducts: ['Toor Dal'],
            quantityPreferences: ['250g', '500g']
          }],
          results: [{
            customerId: 'GRAHAK-001',
            name: 'Aarav Patil',
            segment: 'retail',
            segmentLabel: 'Retail Customers',
            pricingClarity: 82,
            deliveryConfidence: 76,
            purchaseIntent: 75,
            decision: 'would_purchase',
            feedback: '[Simulated] Good pricing clarity.',
            objections: ['Delivery ETA not next to price'],
            journey: [{ step: 1, label: 'Opens Ganesh Trades website', score: 80, status: 'completed' }]
          }],
          scores: {
            overall: { overallUxScore: 76.4, simulatedPurchaseIntention: 68.5 },
            decisions: { would_purchase: 60, hesitant: 25, would_abandon: 15 },
            segmentScores: [{ segment: 'retail', label: 'Retail Customers', count: 20, overallUxScore: 76.4, simulatedPurchaseIntention: 68.5, wouldPurchaseCount: 12, hesitantCount: 5, wouldAbandonCount: 3 }],
            commonObjections: [{ text: 'Delivery ETA not next to price', count: 40, percentage: 40 }],
            improvementOpportunities: [{ text: 'Show delivery ETA', count: 40, priority: 'high' }],
            criticalIssues: []
          },
          catalogSnapshot: { source: 'isolated_fixtures', checks: [{ id: 'BR-001', area: 'loose_weight_pricing', title: 'Loose pricing', status: 'passed', note: '250g = ₹37.50' }], findings: ['No VIP tier in schema'], catalogStats: { totalProducts: 3, inStockCount: 2, outOfStockCount: 1, looseCount: 2, fixedCount: 1, withImageCount: 2, missingImageCount: 1, categories: [] } },
          browserResults: { driver: 'http_read_only_fallback', executed: true, summary: { passed: 5, failed: 0, warnings: 0, notRun: 1, avgLatencyMs: 120, playwrightAvailable: false }, checks: [] },
          openRouterStats: { requestsSent: 0, cacheHits: 0, fallbacksUsed: 100, errorsCount: 0, totalTokens: 0 }
        }
      }
    });
  });

  it('renders header, read-only badge, KPIs, and switches across key tabs', async () => {
    render(<AdminGrahak />);

    expect(screen.getByText('GRAHAK AI')).toBeInTheDocument();
    expect(screen.getByText('STRICT READ-ONLY')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('76.4')).toBeInTheDocument();
      expect(screen.getByText('68.5%')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '100 AI Customers' }));
    expect(screen.getByText('Aarav Patil')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pricing Analysis' }));
    expect(screen.getByText(/No VIP tier in schema/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('Production Safety Guard')).toBeInTheDocument();
  });
});
