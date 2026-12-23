import React, { useMemo, useState } from 'react';
import { currencySymbol, fmtCompact, fmtMoney } from '../api';
import { ChevronIcon, DownloadIcon, PlusIcon, UploadIcon } from './Icons.jsx';

const STATUS_LABEL = {
  SUGGESTED: 'MATCH SUGGESTED',
  NEEDS_REVIEW: 'HUMAN REVIEW',
  UNMATCHED: 'UNMATCHED',
  APPROVED: 'APPROVED',
  POSTED: 'POSTED',
  DUPLICATE: 'DUPLICATE BLOCKED',
  REJECTED: 'REJECTED',
  REVERSED: 'REVERSED',
  RECEIVED: 'PENDING MATCH',
};

export default function SignalsView({ payments, summary, loading = false, apiError = null, onRetry, onSelect, onOpenUpload, onNewInvoice, notify }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [showAll, setShowAll] = useState(false);

  const activeCount = useMemo(() => payments.filter((p) => p.status !== 'POSTED').length, [payments]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return payments.filter((p) => {
      if (status === 'active' && p.status === 'POSTED') return false;
      if (status !== 'active' && status !== 'all' && p.status !== status) return false;
      if (!query) return true;
      return (
        `${p.payment_id} ${p.payer_name} ${p.bank_txn_id} ${(p.top_invoices || []).join(' ')}`
          .toLowerCase()
          .includes(query)
      );
    });
  }, [payments, q, status]);

  const counts = summary?.counts || {};
  const total = summary?.total || 0;
  const resolved = (counts.POSTED || 0) + (counts.DUPLICATE || 0);
  const pct = total ? Math.round((resolved / total) * 100) : 0;
  const curEntries = Object.entries(summary?.awaiting_by_currency || {}).filter(([, v]) => v > 0);
  const fallbackCur = payments[0]?.currency || '';
  const [primaryCur, primaryAmt] = curEntries[0] || [fallbackCur, 0];
  const primaryDisp = fmtCompact(primaryAmt, primaryCur);
  const primarySym = currencySymbol(primaryCur);
  const extraCurs = curEntries.slice(1);
  const reviewCount = counts.NEEDS_REVIEW || 0;
  const visible = showAll ? filtered : filtered.slice(0, 6);
  const remaining = filtered.length - visible.length;

  const isFiltered = Boolean(q.trim()) || status !== 'active';

  const exportCsv = () => {
    const safeCell = (v) => {
      const s = String(v ?? '');
      const clean = /^[=@]/.test(s) ? `'${s}` : s;
      return `"${clean.replace(/"/g, '""')}"`;
    };
    const rows = [
      ['payment_id', 'bank_txn_id', 'payer', 'amount', 'currency', 'payment_date', 'proposed_invoices', 'score', 'flags', 'status'],
      ...filtered.map((p) => [
        p.payment_id,
        p.bank_txn_id || '',
        p.payer_name,
        p.amount,
        p.currency,
        p.payment_date || '',
        (p.top_invoices || []).join('|'),
        p.top_score ?? '',
        (p.flags || []).join('|'),
        p.status,
      ]),
    ];
    const csv = rows.map((r) => r.map(safeCell).join(',')).join('\n');
    const slug = status !== 'active' ? status.toLowerCase() : q.trim() ? 'filtered' : 'reconciliation';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `finsync-${slug}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify(`Exported ${filtered.length} ${isFiltered ? 'filtered ' : ''}payment signal(s).`);
  };

  return (
    <>
      <div className="canvas-intro">
        <div>
          <div className="overline">THE RECEIVABLES FIELD</div>
          <h2>
            Money moves.
            <br />
            <em>Evidence connects.</em>
          </h2>
          <p>
            Follow each incoming payment from raw bank signal to a finance-controlled ledger decision.
          </p>
          <div className="hero-cta-row">
            <button className="btn primary" onClick={onOpenUpload}>
              <UploadIcon /> Import data
            </button>
            <button className="btn ice" onClick={onNewInvoice}>
              <PlusIcon /> Create invoice
            </button>
          </div>
        </div>

        <div className="canvas-orbit" aria-hidden="true">
          <div className="orbit-line ol-1" />
          <div className="orbit-line ol-2" />
          <div className="orbit-line ol-3" />
          <div className="orbit-core">
            <b>{primarySym}</b>
            <small>CASH FLOW</small>
          </div>
          <span className="orbit-pt pt-1">BANK FEED</span>
          <span className="orbit-pt pt-2">AI EVIDENCE</span>
          <span className="orbit-pt pt-3">RULES</span>
          <span className="orbit-pt pt-4">FINANCE</span>
        </div>

        <div className="canvas-metric">
          <small>AWAITING REVIEW</small>
          <b>
            {primaryDisp.num}
            {primaryDisp.unit && <span>{primaryDisp.unit}</span>}
          </b>
          <i>
            {extraCurs.length > 0 && `+ ${extraCurs.map(([c, v]) => fmtMoney(v, c)).join(' · ')} · `}
            {counts.SUGGESTED || 0} suggested ·{' '}
            {counts.APPROVED > 0 && `${counts.APPROVED} approved · `}
            {counts.POSTED || 0} posted
          </i>
          <div className="metric-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <small>{reviewCount} ITEMS REQUIRE HUMAN REVIEW ({pct}% RESOLVED)</small>
        </div>
      </div>

      <div className="workbench">
        <div className="workbench-head">
          <div>
            <div className="overline">PAYMENT SIGNALS</div>
            <h3>Incoming payment signals</h3>
          </div>
          <div className="wb-tools">
            <input
              className="wb-search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setShowAll(false);
              }}
              placeholder="Find payer, payment or invoice…"
              aria-label="Search payment signals"
            />
            <div className="wb-filter-export">
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setShowAll(false);
                }}
                aria-label="Filter payment signals"
              >
                <option value="active">Active signals ({activeCount})</option>
                <option value="NEEDS_REVIEW">Human review</option>
                <option value="SUGGESTED">Suggested</option>
                <option value="UNMATCHED">Unmatched</option>
                <option value="APPROVED">Approved</option>
                <option value="POSTED">Posted</option>
                <option value="DUPLICATE">Duplicate blocked</option>
                <option value="RECEIVED">Pending match</option>
                <option value="all">All signals ({payments.length})</option>
              </select>
              <button className="wb-btn" onClick={exportCsv} disabled={filtered.length === 0}>
                <DownloadIcon /> {isFiltered ? `Export CSV (${filtered.length})` : 'Export CSV'}
              </button>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="sync-loader-wrap" role="status" aria-live="polite">
            <div className="sync-loader-head">
              <div className="sync-spinner" aria-hidden="true">
                <span />
                <span />
                <i />
              </div>
              <div>
                <b>Decoding live cash signals…</b>
                <small>Syncing receivables ledger, match evidence &amp; audit trail</small>
              </div>
            </div>
            <div className="signal-grid">
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <div key={n} className="signal-skel" style={{ animationDelay: `${n * 90}ms` }} />
              ))}
            </div>
          </div>
        ) : apiError ? (
          <div className="api-err-card" role="alert">
            <div className="overline" style={{ color: '#f2a36f' }}>CONNECTION ERROR</div>
            <h4>API request failed</h4>
            <p>{apiError}</p>
            {onRetry && (
              <button type="button" className="btn primary" onClick={onRetry}>
                Retry connection
              </button>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: '#a9bacb' }}>
            No payment signals match the current filter.
          </div>
        ) : (
          <>
            <div className="signal-grid">
              {visible.map((p) => {
                const desc =
                  p.status === 'DUPLICATE'
                    ? `Duplicate of ${p.duplicate_of} · blocked`
                    : p.top_invoices?.length
                    ? `${p.top_invoices.join(' + ')}${p.n_candidates > 1 ? ` · ${p.n_candidates} candidates` : ''}`
                    : p.status === 'RECEIVED'
                    ? 'Click Run matching to evaluate'
                    : 'No eligible invoice candidate found';

                return (
                  <button
                    key={p.payment_id}
                    className={`signal-card acc-${p.status}`}
                    onClick={() => onSelect(p.payment_id)}
                  >
                    <div className="sc-top">
                      <span className="sc-idx">{p.payment_id}</span>
                      <span className="sc-status">{STATUS_LABEL[p.status] || p.status}</span>
                    </div>
                    <div className="sc-amt">{fmtMoney(p.amount, p.currency)}</div>
                    <div className="sc-payer">{p.payer_name}</div>
                    <div className="sc-desc">{desc}</div>
                    <div className="sc-foot">
                      <span>
                        {p.top_score != null ? (
                          <>
                            Evidence score <em>{p.top_score} / 100</em>
                          </>
                        ) : (
                          <>
                            Flags <em>{(p.flags || [])[0]?.replace(/_/g, ' ') || 'Inspect'}</em>
                          </>
                        )}
                      </span>
                      <span className="sc-arrow">↗</span>
                    </div>
                  </button>
                );
              })}
            </div>
            {filtered.length > 6 && (
              <div className="see-more-wrap">
                <button className="see-more-btn" onClick={() => setShowAll((s) => !s)}>
                  {showAll ? 'Show less' : `See more (${remaining} more)`}
                  <ChevronIcon up={showAll} />
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
