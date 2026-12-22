import React, { useEffect, useState } from 'react';
import { apiFetch, ROLES } from './api';
import SignalsView from './components/SignalsView.jsx';
import ReviewView from './components/ReviewView.jsx';
import UploadView from './components/UploadView.jsx';
import AuditView from './components/AuditView.jsx';
import ValidationView from './components/ValidationView.jsx';
import PaymentDetail from './components/PaymentDetail.jsx';
import ChatWidget from './components/ChatWidget.jsx';
import RoleSwitcher from './components/RoleSwitcher.jsx';
import NotificationCenter from './components/NotificationCenter.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import {
  AuditTabIcon,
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
  const [modalPaymentId, setModalPaymentId] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [sheetFull, setSheetFull] = useState(false);
  const dragY = React.useRef(null);
  const [toast, setToast] = useState(null);
  const [matching, setMatching] = useState(false);

  const closeSheets = () => {
    setModalPaymentId(null);
    setUploadOpen(false);
    setSheetFull(false);
  };

  const onSheetTouchStart = (e) => {
    dragY.current = e.touches?.[0]?.clientY ?? null;
  };
  const onSheetTouchEnd = (e, onClose) => {
    if (dragY.current == null) return;
    const endY = e.changedTouches?.[0]?.clientY ?? dragY.current;
    const delta = endY - dragY.current;
    dragY.current = null;
    if (delta < -40) {
      setSheetFull(true);
    } else if (delta > 65) {
      if (sheetFull) setSheetFull(false);
      else onClose();
    }
  };

  const notify = (msg, err = false) => {
    setToast({ msg, err });
    window.clearTimeout(window.__reconlyToast);
    window.__reconlyToast = window.setTimeout(() => setToast(null), 3800);
  };

  const refresh = async () => {
    try {
      const [p, s, h] = await Promise.all([
        apiFetch('/payments', roleValue),
        apiFetch('/summary', roleValue),
        apiFetch('/health', roleValue),
      ]);
      setPayments(p);
      setSummary(s);
      setHealth(h);
    } catch (e) {
      notify(e.message, true);
    }
  };

  useEffect(() => {
    refresh();
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const changeRole = (val) => {
    setRoleValue(val);
    localStorage.setItem('reconly_role', val);
    const [, nextRole] = val.split('|');
    if (nextRole === 'drafter' && tab === 'review') {
      setTab('signals');
    }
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
  const visibleTabs = activeRole === 'drafter' ? TABS.filter((t) => t.id !== 'review') : TABS;
  const effectiveTab = activeRole === 'drafter' && tab === 'review' ? 'signals' : tab;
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
              onSelect={(id) => setModalPaymentId(id)}
              onOpenUpload={() => setUploadOpen(true)}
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
              onChanged={refresh}
              onGoSignals={() => setTab('signals')}
              onSelectPayment={(id) => setModalPaymentId(id)}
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
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && closeSheets()}
        >
          <div className={`detail-dialog ${sheetFull ? 'fullscreen' : ''}`} role="dialog" aria-modal="true">
            <div
              className="detail-head"
              onTouchStart={onSheetTouchStart}
              onTouchEnd={(e) => onSheetTouchEnd(e, closeSheets)}
              onClick={(e) => {
                if (e.target === e.currentTarget) setSheetFull((f) => !f);
              }}
            >
              <div>
                <small>PAYMENT INVESTIGATION</small>
                <h2>{modalPaymentId}</h2>
              </div>
              <button className="close-btn" onClick={closeSheets} aria-label="Close">
                ×
              </button>
            </div>
            <div className="detail-scroll">
              <PaymentDetail
                paymentId={modalPaymentId}
                roleValue={roleValue}
                onChanged={refresh}
                notify={notify}
              />
            </div>
          </div>
        </div>
      )}

      {uploadOpen && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && closeSheets()}
        >
          <div className={`detail-dialog upload-dialog ${sheetFull ? 'fullscreen' : ''}`} role="dialog" aria-modal="true">
            <div
              className="detail-head"
              onTouchStart={onSheetTouchStart}
              onTouchEnd={(e) => onSheetTouchEnd(e, closeSheets)}
              onClick={(e) => {
                if (e.target === e.currentTarget) setSheetFull((f) => !f);
              }}
            >
              <div>
                <small>DATA INGESTION</small>
                <h2>Import invoices, payments &amp; remittance</h2>
              </div>
              <button className="close-btn" onClick={closeSheets} aria-label="Close">
                ×
              </button>
            </div>
            <div className="detail-scroll">
              <UploadView
                compact
                payments={payments}
                roleValue={roleValue}
                onChanged={refresh}
                onGoSignals={closeSheets}
                notify={notify}
              />
            </div>
          </div>
        </div>
      )}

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
