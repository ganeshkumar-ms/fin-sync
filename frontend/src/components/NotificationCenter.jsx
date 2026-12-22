import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtMoney } from '../api';
import { BellIcon } from './Icons.jsx';

export default function NotificationCenter({
  payments = [],
  health,
  roleValue,
  onOpenPayment,
  onGoTab,
  onRunMatching,
}) {
  const [open, setOpen] = useState(false);
  const [readIds, setReadIds] = useState(() => new Set());
  const rootRef = useRef(null);
  const [, activeRole] = (roleValue || 'user3|drafter').split('|');

  useEffect(() => {
    const onDocClick = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const alerts = useMemo(() => {
    const list = [];

    const received = payments.filter((p) => p.status === 'RECEIVED');
    if (received.length > 0) {
      list.push({
        id: `received-${received.length}`,
        tone: 'warn',
        tag: 'PENDING MATCH',
        title: `${received.length} new payment${received.length > 1 ? 's' : ''} ready to match`,
        sub: 'Run the matching engine to score candidates',
        cta: 'Run now ↗',
        run: () => onRunMatching?.(),
      });
    }

    if (activeRole === 'controller') {
      payments
        .filter((p) => p.status === 'APPROVED')
        .forEach((p) => {
          list.push({
            id: `post-${p.payment_id}`,
            tone: 'action',
            tag: 'READY TO POST',
            title: `${p.payment_id} · ${p.payer_name}`,
            sub: `${fmtMoney(p.amount, p.currency)} approved — ready for ledger posting`,
            cta: 'Post ↗',
            run: () => onOpenPayment?.(p.payment_id),
          });
        });
    }

    if (activeRole === 'reviewer') {
      payments
        .filter((p) => p.status === 'NEEDS_REVIEW')
        .forEach((p) => {
          const flag = (p.flags || [])[0]?.replace(/_/g, ' ') || 'Exception flagged';
          list.push({
            id: `rev-${p.payment_id}`,
            tone: 'warn',
            tag: 'HUMAN REVIEW',
            title: `${p.payment_id} · ${p.payer_name}`,
            sub: `${fmtMoney(p.amount, p.currency)} · ${flag}`,
            cta: 'Review ↗',
            run: () => onOpenPayment?.(p.payment_id),
          });
        });

      payments
        .filter((p) => p.status === 'SUGGESTED')
        .slice(0, 4)
        .forEach((p) => {
          list.push({
            id: `sug-${p.payment_id}`,
            tone: 'ok',
            tag: 'MATCH SUGGESTED',
            title: `${p.payment_id} · ${p.payer_name}`,
            sub: `${fmtMoney(p.amount, p.currency)} · Score ${p.top_score ?? '—'}/100`,
            cta: 'Approve ↗',
            run: () => onOpenPayment?.(p.payment_id),
          });
        });
    }

    if (activeRole === 'drafter') {
      payments
        .filter((p) => p.status === 'UNMATCHED')
        .forEach((p) => {
          list.push({
            id: `unm-${p.payment_id}`,
            tone: 'warn',
            tag: 'UNMATCHED',
            title: `${p.payment_id} · ${p.payer_name}`,
            sub: `${fmtMoney(p.amount, p.currency)} · Attach remittance advice`,
            cta: 'Upload ↗',
            run: () => onGoTab?.('upload'),
          });
        });
    }

    payments
      .filter((p) => p.status === 'DUPLICATE')
      .forEach((p) => {
        list.push({
          id: `dup-${p.payment_id}`,
          tone: 'danger',
          tag: 'DUPLICATE BLOCKED',
          title: `${p.payment_id} · ${p.payer_name}`,
          sub: `Duplicate of ${p.duplicate_of || 'existing payment'} blocked`,
          cta: 'Inspect ↗',
          run: () => onOpenPayment?.(p.payment_id),
        });
      });

    if (health?.audit_chain) {
      list.push({
        id: `audit-${health.audit_chain.events}-${health.audit_chain.valid}`,
        tone: health.audit_chain.valid ? 'ok' : 'danger',
        tag: health.audit_chain.valid ? 'AUDIT VERIFIED' : 'AUDIT ALERT',
        title: `SHA-256 Chain · ${health.audit_chain.events} events`,
        sub: health.audit_chain.valid
          ? 'All ledger events cryptographically verified'
          : 'Chain integrity check requires inspection',
        cta: 'Audit ↗',
        run: () => onGoTab?.('audit'),
      });
    }

    return list;
  }, [payments, health, activeRole]);

  const unread = alerts.filter((a) => !readIds.has(a.id)).length;

  const markAllRead = () => {
    setReadIds(new Set(alerts.map((a) => a.id)));
  };

  const trigger = (a) => {
    setReadIds((prev) => new Set([...prev, a.id]));
    setOpen(false);
    a.run?.();
  };

  return (
    <div className={`notif-root ${open ? 'open' : ''}`} ref={rootRef}>
      <button
        type="button"
        className="notif-btn"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications (${unread} unread)`}
        aria-expanded={open}
      >
        <BellIcon />
        {unread > 0 && <span className="notif-count">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div className="notif-menu" role="dialog" aria-label="Action notifications">
          <div className="notif-head">
            <div>
              <b>Action alerts</b>
              <small>{unread} unread · {alerts.length} live</small>
            </div>
            {unread > 0 && (
              <button type="button" className="notif-clear" onClick={markAllRead}>
                Mark all read
              </button>
            )}
          </div>

          <div className="notif-list">
            {alerts.length === 0 ? (
              <div className="notif-empty">All caught up — no pending actions.</div>
            ) : (
              alerts.map((a) => {
                const isRead = readIds.has(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    className={`notif-item tone-${a.tone} ${isRead ? 'read' : ''}`}
                    onClick={() => trigger(a)}
                  >
                    <span className="notif-dot" />
                    <span className="notif-body">
                      <span className="notif-top">
                        <span className="notif-tag">{a.tag}</span>
                        <span className="notif-cta">{a.cta}</span>
                      </span>
                      <b>{a.title}</b>
                      <small>{a.sub}</small>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
