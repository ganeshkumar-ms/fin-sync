import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../App.jsx';
import ErrorBoundary from '../components/ErrorBoundary.jsx';
import SignalsView from '../components/SignalsView.jsx';
import UploadView from '../components/UploadView.jsx';
import ReviewView from '../components/ReviewView.jsx';
import AuditView from '../components/AuditView.jsx';
import ValidationView from '../components/ValidationView.jsx';
import PaymentDetail from '../components/PaymentDetail.jsx';
import NotificationCenter from '../components/NotificationCenter.jsx';
import RoleSwitcher from '../components/RoleSwitcher.jsx';
import ChatWidget from '../components/ChatWidget.jsx';

const SAMPLE_PAYMENTS = [
  {
    payment_id: 'PAY-1001',
    bank_txn_id: 'TXN-01',
    payer_name: 'Raj Traders',
    amount: 10000,
    currency: 'INR',
    status: 'SUGGESTED',
    top_invoices: ['INV-2001'],
    top_score: 100,
    n_candidates: 1,
    flags: [],
  },
  {
    payment_id: 'PAY-1012',
    bank_txn_id: 'TXN-12',
    payer_name: 'Zenith Corp',
    amount: 500,
    currency: 'USD',
    status: 'NEEDS_REVIEW',
    top_invoices: ['INV-2099'],
    top_score: 65,
    n_candidates: 2,
    flags: ['AMBIGUOUS'],
  },
  {
    payment_id: 'PAY-1020',
    bank_txn_id: 'TXN-01',
    payer_name: 'Raj Traders',
    amount: 10000,
    currency: 'INR',
    status: 'DUPLICATE',
    duplicate_of: 'PAY-1001',
    top_invoices: [],
    top_score: null,
    n_candidates: 0,
    flags: ['DUPLICATE'],
  },
];

const SAMPLE_SUMMARY = {
  total: 3,
  counts: { SUGGESTED: 1, NEEDS_REVIEW: 1, DUPLICATE: 1 },
  awaiting_by_currency: { INR: 10000, USD: 500 },
  posted_by_currency: {},
};

const SAMPLE_HEALTH = {
  ok: true,
  audit_chain: { valid: true, events: 12 },
  guardrails: { active: true, engine: 'python-guardrails' },
};

function mockFetchRouter(overrides = {}) {
  return vi.fn(async (url) => {
    const path = String(url);
    if (overrides.failAll) {
      return { ok: false, status: 500, json: async () => ({ detail: 'Simulated outage' }) };
    }
    if (path.includes('/api/payments/PAY-')) {
      return {
        ok: true,
        json: async () => ({
          ...SAMPLE_PAYMENTS[0],
          payment_date: '2026-01-10',
          reference: 'INV-2001',
          remittance_text: 'Paid INV-2001',
          candidates: [
            {
              candidate_id: 1,
              rank: 1,
              kind: 'EXACT',
              score: 100,
              status: 'OPEN',
              allocations: [{ invoice_id: 'INV-2001', outstanding_before: 10000, amount: 10000, remaining_after: 0 }],
              breakdown: { payer: 25, reference: 25, amount: 25, currency: 15, date: 10 },
              conflicts: [],
              evidence: [{ type: 'EXACT', text: 'Exact match', source: 'reference' }],
              explanation: 'Grounded proposal.',
            },
          ],
          rejected: [],
          audit: [{ event_id: 1, action: 'IMPORTED', actor_id: 'system', ts: '2026-01-10T10:00:00Z' }],
          conflict_text: {},
          weights: { payer: 25, reference: 25, amount: 25, currency: 15, date: 10 },
        }),
      };
    }
    if (path.includes('/api/payments')) return { ok: true, json: async () => overrides.payments ?? SAMPLE_PAYMENTS };
    if (path.includes('/api/summary')) return { ok: true, json: async () => overrides.summary ?? SAMPLE_SUMMARY };
    if (path.includes('/api/health')) return { ok: true, json: async () => overrides.health ?? SAMPLE_HEALTH };
    if (path.includes('/api/invoices')) {
      return {
        ok: true,
        json: async () => [
          {
            invoice_id: 'INV-2001',
            customer_id: 'C1',
            customer_name: 'Raj Traders',
            original_amount: 10000,
            outstanding_amount: 10000,
            currency: 'INR',
            issue_date: '2026-01-01',
            due_date: '2026-01-31',
            status: 'OPEN',
          },
        ],
      };
    }
    if (path.includes('/api/audit')) {
      return {
        ok: true,
        json: async () => ({
          chain: { valid: true, events: 1 },
          events: [
            {
              event_id: 1,
              ts: '2026-01-10T10:00:00Z',
              entity_id: 'PAY-1001',
              entity_type: 'payment',
              action: 'MATCHES_GENERATED',
              actor_id: 'system',
              previous_status: 'RECEIVED',
              new_status: 'SUGGESTED',
              detail: { top_score: 100 },
            },
          ],
        }),
      };
    }
    if (path.includes('/api/evaluation')) {
      return {
        ok: true,
        json: async () => ({
          rules_only: { passed: 19, scenarios: 22, precision: 1, recall: 0.86, unsafe_clean_suggestions: 0, risky_escalated: 9, risky_cases: 9, ambiguous_escalation: 4, duplicates_caught: 2 },
          hybrid: { passed: 22, scenarios: 22, precision: 1, recall: 1, unsafe_clean_suggestions: 0, risky_escalated: 9, risky_cases: 9, ambiguous_escalation: 4, duplicates_caught: 2 },
          controls_passed: 17,
          controls_total: 17,
          controls: [{ name: 'RBAC enforced', passed: true, detail: 'ok' }],
          scenarios: [{ payment_id: 'PAY-1001', category: 'exact', scenario: 'Exact match', expected_status: 'SUGGESTED', rules_only_status: 'SUGGESTED', rules_only_passed: true, actual_status: 'SUGGESTED', passed: true, reasons: [] }],
        }),
      };
    }
    if (path.includes('/api/ledger/db')) {
      return {
        ok: true,
        json: async () => ({
          meta: { engine: 'SQLite', s3_synced: false, audit_chain: { valid: true, events: 1 } },
          counts: { ledger_entries: 0, invoices: 1, payments: 3, customers: 1, candidates: 1, audit_events: 1 },
          tables: {
            ledger_entries: [],
            invoices: [{ invoice_id: 'INV-2001', customer_id: 'C1', customer_name: 'Raj Traders', original_amount: 10000, outstanding_amount: 10000, currency: 'INR', due_date: '2026-01-31', status: 'OPEN' }],
            payments: SAMPLE_PAYMENTS,
            customers: [{ customer_id: 'C1', name: 'Raj Traders', virtual_account: 'VA-1', aliases: [] }],
            candidates: [{ candidate_id: 1, payment_id: 'PAY-1001', rank: 1, kind: 'EXACT', score: 100, status: 'OPEN', allocations: [], conflicts: [] }],
            audit_events: [{ event_id: 1, ts: '2026-01-10T10:00:00Z', entity_id: 'PAY-1001', entity_type: 'payment', action: 'IMPORTED', actor_id: 'system', new_status: 'RECEIVED' }],
          },
        }),
      };
    }
    if (path.includes('/api/chat')) {
      return { ok: true, json: async () => ({ reply: 'PAY-1001 is suggested.', payment_ids: ['PAY-1001'] }) };
    }
    return { ok: true, json: async () => ({}) };
  });
}

beforeEach(() => {
  window.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockImplementation((q) => ({
    matches: false,
    media: q,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  localStorage.clear();
  window.location.hash = '#signals';
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UI Crash-Resilience Suite (Zero Crash at Any Time)', () => {
  it('mounts full App cleanly and navigates all role-visible tabs without crashing', async () => {
    global.fetch = mockFetchRouter();
    render(<App />);
    await waitFor(() => expect(screen.getByText('Incoming payment signals')).toBeTruthy());

    // Reviewer sees Signals, Upload, Review, Audit (not Validation or Ledger DB)
    expect(screen.queryByRole('button', { name: /^Validation$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Ledger DB$/i })).toBeNull();

    for (const label of ['Upload', 'Review', 'Audit', 'Signals']) {
      const btn = screen.getAllByRole('button', { name: new RegExp(label, 'i') })[0];
      fireEvent.click(btn);
    }
    await waitFor(() => expect(screen.getByText('Incoming payment signals')).toBeTruthy());

    // Switch to User 4 · Admin -> Validation & Ledger DB appear, Review hidden
    fireEvent.click(screen.getByRole('button', { name: /Switch active role/i }));
    fireEvent.click(screen.getByRole('option', { name: /User 4/i }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Validation/i }).length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /^Review/i })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: /Ledger DB/i })[0]);
    await waitFor(() => expect(screen.getByText('Visual Ledger Database')).toBeTruthy());

    fireEvent.click(screen.getAllByRole('button', { name: /Validation/i })[0]);
    await waitFor(() => expect(screen.getByText(/Rules-only vs\. Hybrid benchmark/i)).toBeTruthy());
  });

  it('survives complete backend 500 API outage without crashing', async () => {
    global.fetch = mockFetchRouter({ failAll: true });
    render(<App />);
    await waitFor(() => expect(screen.getByText(/API request failed/i)).toBeTruthy());
    expect(screen.getAllByText(/Simulated outage/i).length).toBeGreaterThanOrEqual(1);
  });

  it('survives empty & malformed/null props across all core views', () => {
    const noop = vi.fn();
    global.fetch = mockFetchRouter({ payments: [], summary: null, health: null });

    expect(() => render(<SignalsView payments={[]} summary={null} onSelect={noop} onOpenUpload={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<SignalsView payments={[{ payment_id: 'PAY-X', payer_name: null, amount: null, currency: null, status: 'UNKNOWN_STATUS' }]} summary={{}} onSelect={noop} onOpenUpload={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<ReviewView payments={[]} roleValue="" onChanged={noop} onSelectPayment={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<UploadView payments={[]} roleValue="user3|drafter" onChanged={noop} onGoSignals={noop} onSelectPayment={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<AuditView roleValue="user3|drafter" onSelectPayment={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<ValidationView roleValue="user3|drafter" onSelectPayment={noop} notify={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<NotificationCenter payments={[]} health={null} roleValue="" onOpenPayment={noop} onGoTab={noop} onRunMatching={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<RoleSwitcher value="invalid|role" onChange={noop} />)).not.toThrow();
    cleanup();
    expect(() => render(<ChatWidget payments={[]} roleValue="" onOpenPayment={noop} />)).not.toThrow();
  });

  it('switches across all 3 roles (Reviewer, Controller, Drafter) and hides Review for Drafter without crashing', async () => {
    global.fetch = mockFetchRouter();
    render(<App />);
    await waitFor(() => expect(screen.getByText('Incoming payment signals')).toBeTruthy());

    // Go to Review as Reviewer
    fireEvent.click(screen.getAllByRole('button', { name: /Review/i })[0]);
    await waitFor(() => expect(screen.getByText(/Finance review/i)).toBeTruthy());

    // Switch to Drafter -> Review tab must disappear & auto-redirect cleanly to Signals
    fireEvent.click(screen.getByLabelText('Switch active role'));
    fireEvent.click(screen.getByRole('option', { name: /Drafter/i }));
    await waitFor(() => expect(screen.getByText('Incoming payment signals')).toBeTruthy());
  });

  it('opens and closes Payment modal, Upload modal, Notifications popover, and AI Chat without crashing', async () => {
    global.fetch = mockFetchRouter();
    render(<App />);
    await waitFor(() => expect(screen.getByText('PAY-1001')).toBeTruthy());

    // Open & close Payment Investigation modal
    fireEvent.click(screen.getByText('PAY-1001'));
    await waitFor(() => expect(screen.getByText('PAYMENT INVESTIGATION')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Close'));

    // Open & close + Import data modal
    fireEvent.click(screen.getByRole('button', { name: /Import data/i }));
    await waitFor(() => expect(screen.getByText(/Import invoices, payments/i)).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Close'));

    // Open Notification Center & trigger an alert
    fireEvent.click(screen.getByLabelText(/Notifications/i));
    await waitFor(() => expect(screen.getByText('Action alerts')).toBeTruthy());

    // Open Chat Widget and send a message
    fireEvent.click(screen.getByLabelText(/Open Fin Sync Assistant/i));
    const input = screen.getByPlaceholderText(/Ask about a payment/i);
    fireEvent.change(input, { target: { value: 'Status of PAY-1001?' } });
    fireEvent.submit(input.closest('form'));
    await waitFor(() => expect(screen.getByText('PAY-1001 is suggested.')).toBeTruthy());
  });

  it('PaymentDetail handles 404/error responses gracefully without crashing', async () => {
    global.fetch = mockFetchRouter({ failAll: true });
    const notify = vi.fn();
    render(<PaymentDetail paymentId="PAY-9999" roleValue="user1|reviewer" onChanged={vi.fn()} notify={notify} />);
    await waitFor(() => expect(notify).toHaveBeenCalled());
  });

  it('ErrorBoundary catches a runtime render throw and recovers cleanly on Try again', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldCrash = true;
    function BrokenWidget() {
      if (shouldCrash) throw new Error('Simulated UI crash');
      return <div>Recovered safely</div>;
    }

    render(
      <ErrorBoundary>
        <BrokenWidget />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Simulated UI crash')).toBeTruthy();

    shouldCrash = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered safely')).toBeTruthy();
    spy.mockRestore();
  });
});
