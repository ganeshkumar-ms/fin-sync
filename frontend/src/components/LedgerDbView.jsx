import React, { useEffect, useMemo, useState } from 'react';
import { apiFetch, fmtMoney } from '../api';
import { ChevronIcon, RefreshIcon } from './Icons.jsx';
import SheetModal from './SheetModal.jsx';

const TABLE_DEFS = [
  {
    key: 'ledger_entries',
    label: 'Ledger Entries',
    sub: 'Posted & reversed postings',
    cols: [
      { k: 'entry_id', h: 'ENTRY #' },
      { k: 'payment_id', h: 'PAYMENT' },
      { k: 'status', h: 'STATUS' },
      { k: 'posted_by', h: 'POSTED BY' },
      { k: 'posted_at', h: 'POSTED AT' },
      { k: 'allocations', h: 'ALLOCATIONS' },
    ],
    pk: (r) => `ENTRY-${r.entry_id}`,
    title: (r) => `${r.payment_id} · ${r.posted_by || '—'}`,
    foot: (r) => r.status,
  },
  {
    key: 'invoices',
    label: 'Invoices',
    sub: 'Receivables balances',
    cols: [
      { k: 'invoice_id', h: 'INVOICE' },
      { k: 'customer_name', h: 'CUSTOMER' },
      { k: 'original_amount', h: 'ORIGINAL' },
      { k: 'outstanding_amount', h: 'OUTSTANDING' },
      { k: 'due_date', h: 'DUE DATE' },
      { k: 'status', h: 'STATUS' },
    ],
    pk: (r) => r.invoice_id,
    title: (r) => r.customer_name || r.customer_id,
    foot: (r) => fmtMoney(r.outstanding_amount, r.currency),
  },
  {
    key: 'payments',
    label: 'Payments',
    sub: 'Incoming bank receipts',
    cols: [
      { k: 'payment_id', h: 'PAYMENT' },
      { k: 'bank_txn_id', h: 'BANK TXN' },
      { k: 'payer_name', h: 'PAYER' },
      { k: 'amount', h: 'AMOUNT' },
      { k: 'payment_date', h: 'DATE' },
      { k: 'status', h: 'STATUS' },
    ],
    pk: (r) => r.payment_id,
    title: (r) => r.payer_name,
    foot: (r) => fmtMoney(r.amount, r.currency),
  },
  {
    key: 'customers',
    label: 'Customers',
    sub: 'Master & virtual accounts',
    cols: [
      { k: 'customer_id', h: 'CUSTOMER ID' },
      { k: 'name', h: 'NAME' },
      { k: 'virtual_account', h: 'VIRTUAL ACCOUNT' },
      { k: 'aliases', h: 'ALIASES' },
    ],
    pk: (r) => r.customer_id,
    title: (r) => r.name,
    foot: (r) => r.virtual_account || 'No VA',
  },
  {
    key: 'candidates',
    label: 'Candidates',
    sub: 'Ranked match proposals',
    cols: [
      { k: 'candidate_id', h: 'ID' },
      { k: 'payment_id', h: 'PAYMENT' },
      { k: 'rank', h: 'RANK' },
      { k: 'kind', h: 'KIND' },
      { k: 'score', h: 'SCORE' },
      { k: 'status', h: 'STATUS' },
    ],
    pk: (r) => `#${r.candidate_id} · ${r.payment_id}`,
    title: (r) => `${r.kind} (Rank ${r.rank})`,
    foot: (r) => `${r.score}/100 · ${r.status}`,
  },
  {
    key: 'audit_events',
    label: 'Audit Events',
    sub: 'Immutable ledger history',
    cols: [
      { k: 'event_id', h: 'EVENT #' },
      { k: 'ts', h: 'TIME (UTC)' },
      { k: 'entity_id', h: 'ENTITY' },
      { k: 'action', h: 'ACTION' },
      { k: 'actor_id', h: 'ACTOR' },
      { k: 'new_status', h: 'NEW STATUS' },
    ],
    pk: (r) => `#${r.event_id} · ${r.entity_id}`,
    title: (r) => (r.action || '').replace(/_/g, ' '),
    foot: (r) => r.actor_id,
  },
];

function formatCell(row, colKey) {
  const v = row[colKey];
  if (v == null || v === '') return '—';
  if (['amount', 'original_amount', 'outstanding_amount'].includes(colKey)) {
    return fmtMoney(v, row.currency);
  }
  if (colKey === 'allocations' && Array.isArray(v)) {
    return v.map((a) => `${a.invoice_id} (${a.amount})`).join(', ') || '—';
  }
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (colKey === 'ts' || colKey === 'posted_at') return String(v).replace('T', ' ').slice(0, 19);
  if (colKey === 'score') return `${v}/100`;
  return String(v);
}

export default function LedgerDbView({ roleValue, onSelectPayment, notify }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState(null);
  const [activeKey, setActiveKey] = useState('ledger_entries');
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [selectedRow, setSelectedRow] = useState(null);

  const load = async () => {
    setLoading(true);
    setApiError(null);
    try {
      setData(await apiFetch('/ledger/db', roleValue));
    } catch (e) {
      setApiError(e.message || 'Unable to load live ledger database.');
      notify(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [roleValue]);

  const def = TABLE_DEFS.find((t) => t.key === activeKey) || TABLE_DEFS[0];
  const rawRows = data?.tables?.[activeKey] || [];

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return rawRows;
    return rawRows.filter((r) => JSON.stringify(r).toLowerCase().includes(query));
  }, [rawRows, q]);

  const visible = showAll ? filtered : filtered.slice(0, 10);

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <div className="overline">ADMIN LIVE DATABASE VIEW</div>
          <h3>Visual Ledger Database</h3>
        </div>
        <button className="btn primary" disabled={loading} onClick={load}>
          <RefreshIcon /> {loading ? 'Refreshing…' : 'Refresh DB'}
        </button>
      </div>

      {loading && !data ? (
        <div className="sync-loader-wrap" role="status" aria-live="polite">
          <div className="sync-loader-head">
            <div className="sync-spinner" aria-hidden="true">
              <span />
              <span />
              <i />
            </div>
            <div>
              <b>Loading live ledger tables…</b>
              <small>Reading customers, invoices, payments, candidates, ledger entries &amp; audit trail</small>
            </div>
          </div>
          <div className="val-skel-grid">
            <div className="val-skel" />
            <div className="val-skel" />
            <div className="val-skel" />
            <div className="val-skel" />
          </div>
        </div>
      ) : apiError && !data ? (
        <div className="api-err-card" role="alert">
          <div className="overline" style={{ color: '#f2a36f' }}>ACCESS / CONNECTION ERROR</div>
          <h4>Unable to load ledger database</h4>
          <p>{apiError}</p>
          <button type="button" className="btn primary" onClick={load}>Retry</button>
        </div>
      ) : data && (
        <>
          {/* Visual Interactive Relational Table Cards */}
          <div className="db-table-grid" role="tablist" aria-label="Database tables">
            {TABLE_DEFS.map((t) => {
              const isAct = t.key === activeKey;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={isAct}
                  className={`db-table-card ${isAct ? 'active' : ''}`}
                  onClick={() => {
                    setActiveKey(t.key);
                    setQ('');
                    setShowAll(false);
                  }}
                >
                  <div className="db-tc-top">
                    <span className="db-tc-name">{t.label}</span>
                    <span className="db-tc-count">{data.counts?.[t.key] ?? 0}</span>
                  </div>
                  <small>{t.sub}</small>
                </button>
              );
            })}
          </div>

          <div className="ice-panel" style={{ marginTop: 14 }}>
            <div className="ice-panel-head">
              <h4>
                {def.label}{' '}
                <span style={{ fontWeight: 500, fontSize: 12, color: '#5b7288' }}>
                  ({filtered.length} {filtered.length === 1 ? 'row' : 'rows'})
                </span>
              </h4>
              <input
                className="db-search-inp"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setShowAll(false);
                }}
                placeholder={`Filter ${def.label.toLowerCase()}…`}
                aria-label={`Filter ${def.label}`}
              />
            </div>

            {filtered.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: '#5f7489', fontSize: 12.5 }}>
                No rows in {def.label}{q ? ' matching your filter' : ''}.
              </div>
            ) : (
              <>
                <div className="data-table-wrap desktop-only-table">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {def.cols.map((c) => (
                          <th key={c.k}>{c.h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((row, idx) => (
                        <tr
                          key={idx}
                          className="clickable-row"
                          onClick={() => setSelectedRow(row)}
                          title="Inspect full record"
                        >
                          {def.cols.map((c, ci) => (
                            <td key={c.k} className={ci === 0 || c.k.endsWith('_id') ? 'mono' : ''}>
                              {formatCell(row, c.k)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mobile-card-list">
                  {visible.map((row, idx) => (
                    <button
                      key={idx}
                      className="m-row-card"
                      onClick={() => setSelectedRow(row)}
                    >
                      <div className="m-row-top">
                        <span className="mono">{def.pk(row)}</span>
                      </div>
                      <div className="m-row-title">{def.title(row)}</div>
                      <div className="m-row-foot">
                        <span>{def.foot(row)}</span>
                        <span className="m-row-cta">Inspect ↗</span>
                      </div>
                    </button>
                  ))}
                </div>

                {filtered.length > 10 && (
                  <div className="ice-see-more">
                    <button className="btn" onClick={() => setShowAll((s) => !s)}>
                      {showAll ? 'Show less' : `See more (${filtered.length - visible.length} more)`}
                      <ChevronIcon up={showAll} />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {selectedRow && (
        <SheetModal
          kicker={`LEDGER DB · ${def.label.toUpperCase()}`}
          title={def.pk(selectedRow)}
          onClose={() => setSelectedRow(null)}
        >
          <div className="pay-summary">
            <div className="pay-meta">
              {Object.entries(selectedRow)
                .filter(([, val]) => !Array.isArray(val) && typeof val !== 'object')
                .map(([k, val]) => (
                  <div key={k}>
                    <label>{k.replace(/_/g, ' ').toUpperCase()}</label>
                    <b>{val == null || val === '' ? '—' : formatCell(selectedRow, k)}</b>
                  </div>
                ))}
            </div>
          </div>

          {Object.entries(selectedRow)
            .filter(([, val]) => Array.isArray(val) || (val && typeof val === 'object'))
            .map(([k, val]) => (
              <div key={k}>
                <div className="sec-h">{k.replace(/_/g, ' ')}</div>
                <div className="quote-box" style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                  {JSON.stringify(val, null, 2)}
                </div>
              </div>
            ))}

          {(selectedRow.payment_id || selectedRow.entity_type === 'payment') && (
            <div className="btn-row" style={{ marginTop: 16 }}>
              <button
                className="btn primary"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => {
                  const target = selectedRow.payment_id || selectedRow.entity_id;
                  setSelectedRow(null);
                  onSelectPayment?.(target);
                }}
              >
                Inspect {selectedRow.payment_id || selectedRow.entity_id} ↗
              </button>
            </div>
          )}
        </SheetModal>
      )}
    </div>
  );
}
