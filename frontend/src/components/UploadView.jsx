import React, { useEffect, useRef, useState } from 'react';
import { apiFetch, fmtMoney } from '../api';
import { ChevronIcon } from './Icons.jsx';

const fmtBytes = (b) => {
  if (!b) return '0 B';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

function FilePicker({ accept, file, onPick, title, hint }) {
  const inputRef = useRef();
  const [dragOver, setDragOver] = useState(false);

  const handleFiles = (list) => {
    const f = list?.[0];
    if (f) onPick(f);
  };

  return (
    <div
      className={`file-picker ${dragOver ? 'drag' : ''} ${file ? 'has-file' : ''}`}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        style={{ display: 'none' }}
        onChange={(e) => handleFiles(e.target.files)}
      />
      {file ? (
        <div className="fp-selected">
          <div className="fp-file-meta">
            <span className="fp-check">✓</span>
            <div style={{ minWidth: 0 }}>
              <div className="fp-name" title={file.name}>{file.name}</div>
              <div className="fp-size">{fmtBytes(file.size)} · Ready to upload</div>
            </div>
          </div>
          <button
            type="button"
            className="fp-clear"
            onClick={(e) => {
              e.stopPropagation();
              onPick(null);
              if (inputRef.current) inputRef.current.value = '';
            }}
            aria-label="Remove selected file"
          >
            ×
          </button>
        </div>
      ) : (
        <div className="fp-empty">
          <div className="fp-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
          </div>
          <div className="fp-title">{title}</div>
          <div className="fp-sub">
            Drag & drop or <u>browse file</u>
          </div>
          <span className="fp-hint">{hint}</span>
        </div>
      )}
    </div>
  );
}

export default function UploadView({ compact = false, payments = [], roleValue, onChanged, onGoSignals, onSelectPayment, notify }) {
  const [remPid, setRemPid] = useState(payments[0]?.payment_id || '');
  const [invFile, setInvFile] = useState(null);
  const [payFile, setPayFile] = useState(null);
  const [remFile, setRemFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [invoices, setInvoices] = useState([]);
  const [showAllInv, setShowAllInv] = useState(false);
  const [selectedInv, setSelectedInv] = useState(null);

  const loadInvoices = async () => {
    if (compact) return;
    try {
      setInvoices(await apiFetch('/invoices', roleValue));
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    loadInvoices();
  }, [payments.length]);

  const selectedPid = remPid || payments[0]?.payment_id || '';

  const upload = async (path, file, clearFn, extra = {}) => {
    if (!file) return notify('Choose a file first.', true);
    const fd = new FormData();
    fd.append('file', file);
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    setBusy(true);
    try {
      const r = await apiFetch(path, roleValue, { method: 'POST', body: fd });
      const msg = r.imported != null ? `Imported ${r.imported} record(s).` : `Attached remittance (${r.chars} chars).`;
      notify(msg);
      clearFn(null);
      onChanged();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const resetDemo = async () => {
    setBusy(true);
    try {
      const r = await apiFetch('/demo/reset', roleValue, { method: 'POST' });
      notify(`Sample dataset loaded (${r.payments} payments, ${r.invoices} invoices).`);
      onChanged();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    try {
      const r = await apiFetch('/matches/generate', roleValue, { method: 'POST', body: {} });
      notify(`Processed ${r.processed} payments.`);
      onChanged();
      onGoSignals();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={compact ? 'upload-compact' : 'workbench'}>
      {!compact ? (
        <div className="workbench-head">
          <div>
            <div className="overline">DATA INGESTION</div>
            <h3>Import invoices, payments & remittance advice</h3>
          </div>
          <div className="btn-row">
            <button className="btn" disabled={busy} onClick={resetDemo}>
              Reset sample dataset
            </button>
            <button className="btn primary" disabled={busy} onClick={runNow}>
              Run matching now →
            </button>
          </div>
        </div>
      ) : (
        <div className="upload-modal-bar">
          <span>Upload your CSVs or remittance files, then run matching directly.</span>
          <div className="btn-row">
            <button className="btn" disabled={busy} onClick={resetDemo}>
              Reset sample dataset
            </button>
            <button className="btn primary" disabled={busy} onClick={runNow}>
              Run matching now →
            </button>
          </div>
        </div>
      )}

      <div className="upload-grid">
        <div className="drop-card">
          <div className="dc-head">
            <span className="dc-step">LEDGER</span>
            <span className="dc-badge">CSV</span>
          </div>
          <b>Invoice CSV</b>
          <small>Open customer receivables to match incoming receipts against.</small>
          <FilePicker
            accept=".csv"
            file={invFile}
            onPick={setInvFile}
            title="Select invoice file"
            hint="CSV · invoice_id, customer_id, amount, currency"
          />
          <button
            className="btn primary dc-submit"
            disabled={busy || !invFile}
            onClick={() => upload('/invoices/upload', invFile, setInvFile)}
          >
            {busy && invFile ? 'Uploading…' : 'Upload invoices'}
          </button>
        </div>

        <div className="drop-card">
          <div className="dc-head">
            <span className="dc-step">BANK FEED</span>
            <span className="dc-badge">CSV</span>
          </div>
          <b>Payment CSV</b>
          <small>Incoming bank transactions with payer details and references.</small>
          <FilePicker
            accept=".csv"
            file={payFile}
            onPick={setPayFile}
            title="Select payment file"
            hint="CSV · payment_id, bank_txn_id, payer_name, amount"
          />
          <button
            className="btn primary dc-submit"
            disabled={busy || !payFile}
            onClick={() => upload('/payments/upload', payFile, setPayFile)}
          >
            {busy && payFile ? 'Uploading…' : 'Upload payments'}
          </button>
        </div>

        <div className="drop-card">
          <div className="dc-head">
            <span className="dc-step">REMITTANCE</span>
            <span className="dc-badge">TXT · PDF</span>
          </div>
          <b>Remittance advice</b>
          <small>Attach unstructured remittance notes to an existing payment.</small>
          <select
            className="dc-select"
            value={selectedPid}
            onChange={(e) => setRemPid(e.target.value)}
            aria-label="Target payment"
          >
            {payments.length === 0 ? (
              <option value="">No payments loaded</option>
            ) : (
              payments.map((p) => (
                <option key={p.payment_id} value={p.payment_id}>
                  {p.payment_id} · {p.payer_name} ({fmtMoney(p.amount, p.currency)})
                </option>
              ))
            )}
          </select>
          <FilePicker
            accept=".txt,.pdf"
            file={remFile}
            onPick={setRemFile}
            title="Select remittance document"
            hint="TXT or PDF · parsed as untrusted evidence"
          />
          <button
            className="btn primary dc-submit"
            disabled={busy || !remFile || !selectedPid}
            onClick={() => upload('/remittance/upload', remFile, setRemFile, { payment_id: selectedPid })}
          >
            {busy && remFile ? 'Attaching…' : 'Attach remittance'}
          </button>
        </div>
      </div>

      {!compact && invoices.length > 0 && (
        <div className="ice-panel" style={{ marginTop: 16 }}>
          <div className="ice-panel-head">
            <h4>Loaded Receivables Ledger ({invoices.length} invoices)</h4>
            <span>
              {invoices.filter((i) => i.outstanding_amount > 0).length} open ·{' '}
              {invoices.filter((i) => i.status === 'SETTLED').length} settled
            </span>
          </div>
          <div className="data-table-wrap desktop-only-table">
            <table className="data-table">
              <thead>
                <tr>
                  <th>INVOICE</th>
                  <th>CUSTOMER</th>
                  <th>ORIGINAL</th>
                  <th>OUTSTANDING</th>
                  <th>DUE DATE</th>
                  <th>STATUS</th>
                </tr>
              </thead>
              <tbody>
                {(showAllInv ? invoices : invoices.slice(0, 6)).map((inv) => (
                  <tr
                    key={inv.invoice_id}
                    className="clickable-row"
                    onClick={() => setSelectedInv(inv)}
                  >
                    <td className="mono">{inv.invoice_id}</td>
                    <td><b>{inv.customer_name}</b></td>
                    <td>{fmtMoney(inv.original_amount, inv.currency)}</td>
                    <td><b>{fmtMoney(inv.outstanding_amount, inv.currency)}</b></td>
                    <td className="mono">{inv.due_date}</td>
                    <td>
                      <span className={`sc-status acc-${inv.status === 'SETTLED' ? 'POSTED' : inv.status === 'PARTIAL' ? 'NEEDS_REVIEW' : 'SUGGESTED'}`}>
                        {inv.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mobile-card-list">
            {(showAllInv ? invoices : invoices.slice(0, 6)).map((inv) => (
              <button
                key={inv.invoice_id}
                className="m-row-card"
                onClick={() => setSelectedInv(inv)}
              >
                <div className="m-row-top">
                  <span className="mono">{inv.invoice_id}</span>
                  <span className={`sc-status acc-${inv.status === 'SETTLED' ? 'POSTED' : inv.status === 'PARTIAL' ? 'NEEDS_REVIEW' : 'SUGGESTED'}`}>
                    {inv.status}
                  </span>
                </div>
                <div className="m-row-title">{inv.customer_name}</div>
                <div className="m-row-foot">
                  <b>{fmtMoney(inv.outstanding_amount, inv.currency)}</b>
                  <span className="m-row-cta">Details ↗</span>
                </div>
              </button>
            ))}
          </div>
          {invoices.length > 6 && (
            <div className="ice-see-more">
              <button className="btn" onClick={() => setShowAllInv((s) => !s)}>
                {showAllInv ? 'Show less' : `See more (${invoices.length - 6} more)`}
                <ChevronIcon up={showAllInv} />
              </button>
            </div>
          )}
        </div>
      )}

      {selectedInv && (
        <div
          className="overlay"
          onClick={(e) => e.target === e.currentTarget && setSelectedInv(null)}
        >
          <div className="detail-dialog" role="dialog" aria-modal="true">
            <div className="detail-head">
              <div>
                <small>RECEIVABLE INVOICE</small>
                <h2>{selectedInv.invoice_id}</h2>
              </div>
              <button className="close-btn" onClick={() => setSelectedInv(null)} aria-label="Close">
                ×
              </button>
            </div>
            <div className="detail-scroll">
              <div className="pay-summary">
                <div className="sc-top">
                  <span className="sc-idx">{selectedInv.customer_id}</span>
                  <span className={`sc-status acc-${selectedInv.status === 'SETTLED' ? 'POSTED' : selectedInv.status === 'PARTIAL' ? 'NEEDS_REVIEW' : 'SUGGESTED'}`}>
                    {selectedInv.status}
                  </span>
                </div>
                <div className="big-amt">{fmtMoney(selectedInv.outstanding_amount, selectedInv.currency)}</div>
                <div style={{ fontWeight: 600, color: '#263b57' }}>{selectedInv.customer_name}</div>
                <div className="pay-meta">
                  <div><label>ORIGINAL AMOUNT</label><b>{fmtMoney(selectedInv.original_amount, selectedInv.currency)}</b></div>
                  <div><label>PAID SO FAR</label><b>{fmtMoney(selectedInv.original_amount - selectedInv.outstanding_amount, selectedInv.currency)}</b></div>
                  <div><label>ISSUE DATE</label><b>{selectedInv.issue_date}</b></div>
                  <div><label>DUE DATE</label><b>{selectedInv.due_date}</b></div>
                </div>
              </div>

              <div className="sec-h">Linked incoming payments</div>
              {(() => {
                const linked = payments.filter((p) => (p.top_invoices || []).includes(selectedInv.invoice_id));
                if (!linked.length) {
                  return (
                    <div className="warn-box soft">
                      No incoming payment currently proposes this invoice as its top allocation.
                    </div>
                  );
                }
                return linked.map((p) => (
                  <button
                    key={p.payment_id}
                    className="cand-card clickable-card"
                    onClick={() => {
                      setSelectedInv(null);
                      onSelectPayment?.(p.payment_id);
                    }}
                  >
                    <div className="cand-top" style={{ marginBottom: 4 }}>
                      <span className="mono">{p.payment_id} · {p.payer_name}</span>
                      <span className={`sc-status acc-${p.status}`}>{p.status.replace('_', ' ')}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: '#263b57' }}>
                      <b>{fmtMoney(p.amount, p.currency)}</b>
                      <span style={{ color: '#d58a60', fontWeight: 600 }}>Inspect payment ↗</span>
                    </div>
                  </button>
                ));
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
