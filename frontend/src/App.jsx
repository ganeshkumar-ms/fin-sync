import React, { useEffect, useState } from 'react';
import { apiFetch, ROLES } from './api';
import SignalsView from './components/SignalsView.jsx';
import ReviewView from './components/ReviewView.jsx';
import UploadView from './components/UploadView.jsx';
import AuditView from './components/AuditView.jsx';
import ValidationView from './components/ValidationView.jsx';
import LedgerDbView from './components/LedgerDbView.jsx';
import PaymentDetail from './components/PaymentDetail.jsx';
import ChatWidget from './components/ChatWidget.jsx';
import RoleSwitcher from './components/RoleSwitcher.jsx';
import NotificationCenter from './components/NotificationCenter.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import SheetModal from './components/SheetModal.jsx';
import CreateInvoiceModal from './components/CreateInvoiceModal.jsx';
import {
  AuditTabIcon,
  DatabaseIcon,
  ReviewTabIcon,
  SignalsIcon,
  UploadTabIcon,
  ValidationTabIcon,
} from './components/Icons.jsx';

const TABS = [
  { id: 'signals', label: 'Signals', Icon: SignalsIcon },
  { id: 'upload', label: 'Upload', Icon: UploadTabIcon },
  { id: 'review', label: 'Review', Icon: ReviewTabIcon },
  { id: 'audit', label: 'Audit', Icon: AuditTabIcon },
  { id: 'ledger', label: 'Ledger DB', Icon: DatabaseIcon },
  { id: 'validation', label: 'Validation', Icon: ValidationTabIcon },
];

const VALID_TABS = new Set(TABS.map((t) => t.id));
const tabFromHash = () => {
  const h = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  return VALID_TABS.has(h) ? h : 'signals';
};

export default function App() {
  const [tab, setTabState] = useState(tabFromHash);
  const setTab = (next) => {
    const id = VALID_TABS.has(next) ? next : 'signals';
    setTabState(id);
    if (window.location.hash !== `#${id}`) {
      window.history.replaceState(null, '', `#${id}`);
    }
  };
  const [roleValue, setRoleValue] = useState(() => {
    const saved = localStorage.getItem('reconly_role');
    return ROLES.some((r) => r.value === saved) ? saved : ROLES[0].value;
  });
  const [payments, setPayments] = useState([]);
  const [summary, setSummary] = useState(null);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState(null);
  const [modalPaymentId, setModalPaymentId] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [createInvOpen, setCreateInvOpen] = useState(false);
  const [invRefreshKey, setInvRefreshKey] = useState(0);
  const [toast, setToast] = useState(null);
  const [matching, setMatching] = useState(false);

  const notify = (msg, err = false) => {
    setToast({ msg, err });
    window.clearTimeout(window.__reconlyToast);
    window.__reconlyToast = window.setTimeout(() => setToast(null), 3800);
  };

  const refresh = async (overrideRole) => {
    const rVal = overrideRole || roleValue;
    setApiError(null);
    try {
      const [p, s, h] = await Promise.all([
        apiFetch('/payments', rVal),
        apiFetch('/summary', rVal),
        apiFetch('/health', rVal),
      ]);
      setPayments(p);
      setSummary(s);
      setHealth(h);
    } catch (e) {
      setApiError(e.message || 'Unable to reach Fin Sync API.');
      notify(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const isTabAllowed = (tabId, role) => {
    if (tabId === 'review') return role === 'reviewer' || role === 'controller';
    if (tabId === 'validation' || tabId === 'ledger') return role === 'admin';
    return true;
  };

  const changeRole = (val) => {
    setRoleValue(val);
    localStorage.setItem('reconly_role', val);
    const [, nextRole] = val.split('|');
    if (!isTabAllowed(tab, nextRole)) {
      setTab('signals');
    }
    refresh(val);
  };

  const runMatching = async () => {
    setMatching(true);
    try {
      const r = await apiFetch('/matches/generate', roleValue, { method: 'POST', body: {} });
      notify(`Processed ${r.processed} payments.`);
      await refresh();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setMatching(false);
    }
  };

  const [, activeRole] = (roleValue || 'user3|drafter').split('|');
  const visibleTabs = TABS.filter((t) => isTabAllowed(t.id, activeRole));
  const effectiveTab = isTabAllowed(tab, activeRole) ? tab : 'signals';
  const pendingMatch = summary?.counts?.RECEIVED || 0;
  const reviewBadge = payments.filter((p) => ['NEEDS_REVIEW', 'SUGGESTED', 'APPROVED'].includes(p.status)).length;

  return (
    <div className="page-wrap">
      <header className="top-heading">
        <div className="top-title">
          <img src="/finsync-logo.png" alt="Fin Sync" className="top-logo" />
          <h1>
            FIN <span>SYNC.</span>
          </h1>
        </div>

        <nav className="nav-pills" aria-label="Primary navigation">
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              className={`nav-pill ${effectiveTab === t.id ? 'active' : ''}`}
              onClick={() => {
                setTab(t.id);
                setModalPaymentId(null);
                window.scrollTo(0, 0);
              }}
            >
              <span className="nav-lbl">{t.label}</span>
              {t.id === 'review' && <span className="badge">{reviewBadge}</span>}
            </button>
          ))}
        </nav>

        <div className="top-actions">
          <div className="top-user-bar">
            <NotificationCenter
              payments={payments}
              health={health}
              roleValue={roleValue}
              onOpenPayment={(id) => setModalPaymentId(id)}
              onGoTab={(next) => {
                setTab(next);
                setModalPaymentId(null);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onRunMatching={runMatching}
            />
            <RoleSwitcher value={roleValue} onChange={changeRole} />
          </div>
          {pendingMatch > 0 && (
            <button className="btn primary run-match-btn" disabled={matching} onClick={runMatching}>
              {matching ? 'Matching…' : `Run matching (${pendingMatch})`}
            </button>
          )}
        </div>
      </header>

      <section className="canvas" aria-label="Fin Sync workspace">
        <div className="canvas-topline">
          <div className="canvas-brand">
            <span>CASH, DECODED</span>
          </div>
          <div className="canvas-live">
            <i className="live-dot" />
            <span>{health?.ok ? 'LIVE PROCESSING' : 'CONNECTING…'}</span>
            <span>·</span>
            <span>
              AUDIT: {health?.audit_chain?.valid ? `${health.audit_chain.events} VERIFIED` : 'CHECKING…'}
            </span>
          </div>
        </div>

        <ErrorBoundary key={effectiveTab} onReset={refresh}>
          {effectiveTab === 'signals' && (
            <SignalsView
              payments={payments}
              summary={summary}
              loading={loading}
              apiError={apiError}
              onRetry={() => {
                setLoading(true);
                refresh();
              }}
              onSelect={(id) => setModalPaymentId(id)}
              onOpenUpload={() => setUploadOpen(true)}
              onNewInvoice={() => setCreateInvOpen(true)}
              notify={notify}
            />
          )}
          {effectiveTab === 'review' && (
            <ReviewView
              payments={payments}
              roleValue={roleValue}
              onChanged={refresh}
              onSelectPayment={(id) => setModalPaymentId(id)}
              notify={notify}
            />
          )}
          {effectiveTab === 'upload' && (
            <UploadView
              payments={payments}
              roleValue={roleValue}
              refreshKey={invRefreshKey}
              onChanged={refresh}
              onGoSignals={() => setTab('signals')}
              onSelectPayment={(id) => setModalPaymentId(id)}
              onNewInvoice={() => setCreateInvOpen(true)}
              notify={notify}
            />
          )}
          {effectiveTab === 'audit' && (
            <AuditView
              roleValue={roleValue}
              onSelectPayment={(id) => setModalPaymentId(id)}
              notify={notify}
            />
          )}
          {effectiveTab === 'ledger' && (
            <LedgerDbView
              roleValue={roleValue}
              onSelectPayment={(id) => setModalPaymentId(id)}
              notify={notify}
            />
          )}
          {effectiveTab === 'validation' && (
            <ValidationView
              roleValue={roleValue}
              onSelectPayment={(id) => setModalPaymentId(id)}
              notify={notify}
            />
          )}
        </ErrorBoundary>
      </section>

      {modalPaymentId && (
        <SheetModal
          kicker="PAYMENT INVESTIGATION"
          title={modalPaymentId}
          onClose={() => setModalPaymentId(null)}
        >
          <PaymentDetail
            paymentId={modalPaymentId}
            roleValue={roleValue}
            onChanged={refresh}
            notify={notify}
          />
        </SheetModal>
      )}

      {uploadOpen && (
        <SheetModal
          wide
          kicker="DATA INGESTION"
          title="Import invoices, payments & remittance"
          onClose={() => setUploadOpen(false)}
        >
          <UploadView
            compact
            payments={payments}
            roleValue={roleValue}
            onChanged={refresh}
            onGoSignals={() => setUploadOpen(false)}
            notify={notify}
          />
        </SheetModal>
      )}

      <CreateInvoiceModal
        open={createInvOpen}
        defaultCurrency={payments[0]?.currency}
        roleValue={roleValue}
        onClose={() => setCreateInvOpen(false)}
        onCreated={() => {
          setInvRefreshKey((k) => k + 1);
          refresh();
        }}
        notify={notify}
      />

      <ChatWidget
        payments={payments}
        roleValue={roleValue}
        onOpenPayment={(id) => setModalPaymentId(id)}
      />

      <nav className="mobile-dock" aria-label="Mobile navigation">
        {visibleTabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            className={`dock-item ${effectiveTab === id ? 'active' : ''}`}
            onClick={() => {
              setTab(id);
              setModalPaymentId(null);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <span className="dock-ico">
              <Icon />
              {id === 'review' && reviewBadge > 0 && (
                <span className="dock-badge">{reviewBadge}</span>
              )}
            </span>
            <span className="dock-lbl">{label}</span>
          </button>
        ))}
      </nav>

      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
