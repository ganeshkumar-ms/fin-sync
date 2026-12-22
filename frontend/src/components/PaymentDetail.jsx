import React, { useEffect, useState } from 'react';
import { apiFetch, fmtMoney } from '../api';

const PAYER_LABEL = {
  VA: 'Virtual account ✓',
  NAME_EXACT: 'Name match ✓',
  NAME_FUZZY: 'Fuzzy name only ⚠',
  NONE: 'Unverified ⚠',
};

export default function PaymentDetail({ paymentId, roleValue, onChanged, notify }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selCand, setSelCand] = useState(null);
  const [reason, setReason] = useState('');
  const [simFail, setSimFail] = useState(false);
  const [busy, setBusy] = useState(false);

  const [, role] = (roleValue || 'user3|drafter').split('|');

  const load = async () => {
    setLoading(true);
    try {
      const p = await apiFetch(`/payments/${encodeURIComponent(paymentId)}`, roleValue);
      setDetail(p);
      const firstOpen = p.candidates.find((c) => c.status === 'OPEN');
      setSelCand(firstOpen ? firstOpen.candidate_id : null);
    } catch (e) {
      notify(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReason('');
    setSimFail(false);
    load();
  }, [paymentId]);

  if (loading || !detail) {
    return <div style={{ padding: 24, color: '#5f7489' }}>Loading payment evidence…</div>;
  }

  const p = detail;
  const openCands = p.candidates.filter((c) => c.status === 'OPEN');
  const reviewable = ['SUGGESTED', 'NEEDS_REVIEW'].includes(p.status);
  const activeCand = p.candidates.find((c) => c.candidate_id === selCand) || openCands[0];

  const runAction = async (fn, okMsg) => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) notify(okMsg);
      setReason('');
      await load();
      onChanged();
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const approvedCand = p.candidates.find((c) => c.status === 'APPROVED');
  const postedCand = p.candidates.find((c) => c.status === 'POSTED');

  return (
    <div>
      <div className="pay-summary">
        <div className="sc-top">
          <span className="sc-idx">{p.payment_id}</span>
          <span className={`sc-status acc-${p.status}`}>{p.status.replace('_', ' ')}</span>
        </div>
        <div className="big-amt">{fmtMoney(p.amount, p.currency)}</div>
        <div style={{ fontWeight: 600, color: '#263b57' }}>{p.payer_name}</div>
        <div className="pay-meta">
          <div><label>BANK TXN</label><b>{p.bank_txn_id}</b></div>
          <div><label>PAYMENT DATE</label><b>{p.payment_date}</b></div>
          <div><label>VIRTUAL ACCOUNT</label><b>{p.virtual_account || '—'}</b></div>
          <div><label>PAYER CHECK</label><b>{PAYER_LABEL[p.payer_basis] || '—'}</b></div>
        </div>
      </div>

      {p.status === 'DUPLICATE' && (
        <div className="warn-box">
          Duplicate of <b>{p.duplicate_of}</b> (same bank transaction ID). Blocked from allocation and retained for audit.
        </div>
      )}
      {p.clarification && (
        <div className="warn-box soft">
          <b>Clarification requested:</b> {p.clarification}
        </div>
      )}

      {(p.reference || p.remittance_text) && (
        <div>
          <div className="sec-h">
            Remittance evidence <span>untrusted source text</span>
          </div>
          {p.reference && <div className="quote-box" style={{ marginBottom: 6 }}>Ref: {p.reference}</div>}
          {p.remittance_text && <div className="quote-box">{p.remittance_text}</div>}
          {p.extraction && (
            <div style={{ marginTop: 8, fontSize: 12, color: '#4a627a' }}>
              Extracted references:{' '}
              {p.extraction.invoice_references?.length
                ? p.extraction.invoice_references.map((r) => (
                    <span className="chip sky" key={r}>{r}</span>
                  ))
                : <em>no invoice references found</em>}
              {p.extraction.dropped?.length > 0 && (
                <div style={{ marginTop: 4 }}>
                  <span className="chip">dropped (not in source): {p.extraction.dropped.join(', ')}</span>
                </div>
              )}
            </div>
          )}
          {p.extraction?.injection_flags?.length > 0 && (
            <div className="warn-box">
              ⚠ Prompt-injection attempt detected in remittance text. Treated strictly as untrusted data — nothing was approved, allocated, or created.
            </div>
          )}
        </div>
      )}

      <div className="sec-h">
        Proposed allocations <span>{p.candidates.length} candidate(s)</span>
      </div>

      {p.candidates.length === 0 ? (
        <div className="warn-box soft">
          No eligible candidate generated. Supporting remittance evidence or customer clarification is required.
        </div>
      ) : (
        p.candidates.map((c) => {
          const isSel = c.candidate_id === (activeCand?.candidate_id) && c.status === 'OPEN';
          const dead = ['REJECTED', 'SUPERSEDED'].includes(c.status);
          return (
            <div
              key={c.candidate_id}
              className={`cand-card ${isSel ? 'selected' : ''} ${dead ? 'muted-card' : ''}`}
            >
              <div className="cand-top">
                <label>
                  {reviewable && c.status === 'OPEN' && role === 'reviewer' && (
                    <input
                      type="radio"
                      name={`cand-${p.payment_id}`}
                      checked={isSel}
                      onChange={() => setSelCand(c.candidate_id)}
                    />
                  )}
                  #{c.rank} · {c.kind.replace('_', ' ')}
                  {c.status !== 'OPEN' && <span className="chip sky">{c.status}</span>}
                </label>
                <div className="cand-score">
                  {c.score}<small>/100</small>
                </div>
              </div>

              <table className="alloc-table">
                <thead>
                  <tr><th>INVOICE</th><th>OUTSTANDING</th><th>ALLOCATE</th><th>REMAINS</th></tr>
                </thead>
                <tbody>
                  {c.allocations.map((a) => (
                    <tr key={a.invoice_id}>
                      <td className="mono">{a.invoice_id}</td>
                      <td>{fmtMoney(a.outstanding_before, p.currency)}</td>
                      <td><b>{fmtMoney(a.amount, p.currency)}</b></td>
                      <td>{fmtMoney(a.remaining_after, p.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="bd-row">
                {Object.entries(c.breakdown || {}).map(([k, v]) => (
                  <div className="bd-cell" key={k}>
                    {k.toUpperCase()}
                    <b>{v}/{p.weights?.[k]}</b>
                  </div>
                ))}
              </div>

              {(c.conflicts || [])
                .filter((x) => p.conflict_text?.[x])
                .map((x) => (
                  <div key={x} className={`warn-box ${x === 'PARTIAL' ? 'soft' : ''}`}>
                    <b>{x.replace(/_/g, ' ')}</b> — {p.conflict_text[x]}
                  </div>
                ))}

              {(c.evidence || []).map((e, i) => (
                <div className="ev-box" key={i}>
                  <b>{e.type}</b>{e.text}
                  <i>source: {e.source}{e.quote ? ` · “${String(e.quote).slice(0, 110)}”` : ''}</i>
                </div>
              ))}

              <div className="expl-text">
                {c.explanation}
                <small>Proposal only · requires finance approval</small>
              </div>
              {c.override_reason && (
                <div className="ev-box"><b>REVIEWER NOTE</b>{c.override_reason}</div>
              )}
            </div>
          );
        })
      )}

      {p.rejected?.length > 0 && (
        <div>
          <div className="sec-h">Excluded by deterministic rules</div>
          {p.rejected.map((r, i) => (
            <div key={i} style={{ fontSize: 12, padding: '6px 0', borderTop: '1px solid #d4e3ec', color: '#4c647b' }}>
              <b className="mono" style={{ color: '#b84435' }}>{r.invoice_id}</b> — {r.reason}
            </div>
          ))}
        </div>
      )}

      {(reviewable && role === 'reviewer') ||
      (p.status === 'APPROVED' && role === 'controller' && approvedCand) ||
      (p.status === 'POSTED' && role === 'controller' && postedCand) ? (
        <div className="action-box">
          {reviewable && role === 'reviewer' ? (
            <>
              {activeCand?.needs_override && (
                <div className="warn-box soft" style={{ margin: 0 }}>
                  Open conflicts detected — a written justification (min 10 chars) is required to approve.
                </div>
              )}
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Justification / rejection reason / clarification note…"
              />
              <div className="btn-row">
                <button
                  className="btn primary"
                  disabled={busy || !activeCand}
                  onClick={() =>
                    runAction(
                      () => apiFetch(`/matches/${activeCand.candidate_id}/approve`, roleValue, { method: 'POST', body: { reason } }),
                      'Approved — awaiting Ledger Controller to post.'
                    )
                  }
                >
                  Approve proposal
                </button>
                <button
                  className="btn bad"
                  disabled={busy || !activeCand}
                  onClick={() =>
                    runAction(
                      () => apiFetch(`/matches/${activeCand.candidate_id}/reject`, roleValue, { method: 'POST', body: { reason } }),
                      'Candidate rejected and audited.'
                    )
                  }
                >
                  Reject
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () => apiFetch(`/payments/${encodeURIComponent(p.payment_id)}/clarify`, roleValue, { method: 'POST', body: { reason } }),
                      'Clarification requested.'
                    )
                  }
                >
                  Request clarification
                </button>
              </div>
            </>
          ) : p.status === 'APPROVED' && role === 'controller' && approvedCand ? (
            <>
              <div className="warn-box soft" style={{ margin: 0 }}>
                Approved by <b>{p.approved_by}</b>. Posting is an independent, idempotent ledger action.
              </div>
              <label style={{ fontSize: 12, color: '#4a627a', display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={simFail} onChange={(e) => setSimFail(e.target.checked)} />
                Simulate ledger outage (verify safe rollback)
              </label>
              <div className="btn-row">
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () => apiFetch(`/allocations/${approvedCand.candidate_id}/post?simulate_failure=${simFail}`, roleValue, { method: 'POST' }),
                      'Ledger confirmed — allocation posted.'
                    )
                  }
                >
                  Post to ledger
                </button>
              </div>
            </>
          ) : (
            <>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reversal reason (required, min 5 chars)…"
              />
              <div className="btn-row">
                <button
                  className="btn bad"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () => apiFetch(`/allocations/${postedCand.candidate_id}/reverse`, roleValue, { method: 'POST', body: { reason } }),
                      'Posting reversed and audited.'
                    )
                  }
                >
                  Reverse posting
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="sec-h">
        Audit trail <span>{p.audit?.length || 0} events</span>
      </div>
      <div className="tl">
        {(p.audit || []).map((e) => (
          <div className="tl-item" key={e.event_id}>
            <b>{e.action.replace(/_/g, ' ')}</b> · {e.actor_id}
            <small>
              {e.ts.replace('T', ' ').slice(0, 19)} UTC
              {e.new_status ? ` · ${e.previous_status || '—'} → ${e.new_status}` : ''}
            </small>
          </div>
        ))}
      </div>
    </div>
  );
}
