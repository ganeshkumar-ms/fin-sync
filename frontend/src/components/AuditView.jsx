import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { ChevronIcon } from './Icons.jsx';
import SheetModal from './SheetModal.jsx';

const INITIAL_LIMIT = 8;

export default function AuditView({ roleValue, onSelectPayment, notify }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState(null);
  const [pid, setPid] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState(null);

  const load = async (filterPid) => {
    setLoading(true);
    setApiError(null);
    try {
      const q = filterPid ? `?payment_id=${encodeURIComponent(filterPid)}` : '';
      setData(await apiFetch('/audit' + q, roleValue));
      setShowAll(false);
    } catch (e) {
      setApiError(e.message || 'Unable to load audit trail.');
      notify(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(pid);
  }, []);

  const events = data?.events || [];
  const visible = showAll ? events : events.slice(0, INITIAL_LIMIT);
  const remaining = events.length - visible.length;

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <div className="overline">IMMUTABLE LEDGER EVIDENCE</div>
          <h3>Append-only audit trail</h3>
        </div>
        <div className="wb-tools">
          <input
            value={pid}
            onChange={(e) => setPid(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load(pid.trim())}
            placeholder="Filter by Payment ID (Enter)…"
          />
          <button className="btn primary" onClick={() => load(pid.trim())}>
            Filter
          </button>
        </div>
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
              <b>Verifying SHA-256 audit chain…</b>
              <small>Loading append-only ledger events and cryptographic hashes</small>
            </div>
          </div>
          <div className="val-skel tall" />
        </div>
      ) : apiError && !data ? (
        <div className="api-err-card" role="alert">
          <div className="overline" style={{ color: '#f2a36f' }}>CONNECTION ERROR</div>
          <h4>Unable to load audit trail</h4>
          <p>{apiError}</p>
          <button type="button" className="btn primary" onClick={() => load(pid.trim())}>
            Retry
          </button>
        </div>
      ) : data && (
        <div className="ice-panel">
          <div className="ice-panel-head">
            <h4>
              SHA-256 Chain:{' '}
              <span className={data.chain.valid ? 'pass-txt' : 'fail-txt'}>
                {data.chain.valid ? 'VERIFIED' : 'BROKEN'}
              </span>
            </h4>
            <span>
              Showing {visible.length} of {events.length} events · {data.chain.events} hashed
            </span>
          </div>

          <div className="data-table-wrap desktop-only-table">
            <table className="data-table">
              <thead>
                <tr>
                  <th>TIME (UTC)</th>
                  <th>ENTITY</th>
                  <th>ACTION</th>
                  <th>ACTOR</th>
                  <th>TRANSITION</th>
                  <th>EVIDENCE / DETAIL</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => {
                  const isPay = (e.entity_type || '').toLowerCase() === 'payment';
                  return (
                    <tr
                      key={e.event_id}
                      className="clickable-row"
                      onClick={() => (isPay ? onSelectPayment?.(e.entity_id) : setSelectedEvent(e))}
                      title={isPay ? `Inspect ${e.entity_id}` : 'View event details'}
                    >
                      <td className="mono">{e.ts.replace('T', ' ').slice(0, 19)}</td>
                      <td className="mono">{e.entity_id} ↗</td>
                      <td><b>{e.action.replace(/_/g, ' ')}</b></td>
                      <td>{e.actor_id}</td>
                      <td>{e.new_status ? `${e.previous_status || '—'} → ${e.new_status}` : '—'}</td>
                      <td style={{ maxWidth: 320, fontSize: 11, color: '#566d84', wordBreak: 'break-word' }}>
                        {e.evidence_reference ? `${e.evidence_reference} · ` : ''}
                        {JSON.stringify(e.detail).slice(0, 180)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mobile-card-list">
            {visible.map((e) => (
              <button
                key={e.event_id}
                className="m-row-card"
                onClick={() => setSelectedEvent(e)}
              >
                <div className="m-row-top">
                  <span className="mono">{e.entity_id}</span>
                  <span className="m-row-time">{e.ts.slice(11, 19)} UTC</span>
                </div>
                <div className="m-row-title">{e.action.replace(/_/g, ' ')}</div>
                <div className="m-row-foot">
                  <span>{e.actor_id}{e.new_status ? ` · ${e.new_status}` : ''}</span>
                  <span className="m-row-cta">Details ↗</span>
                </div>
              </button>
            ))}
          </div>

          {events.length > INITIAL_LIMIT && (
            <div className="ice-see-more">
              <button className="btn" onClick={() => setShowAll((s) => !s)}>
                {showAll ? 'Show less' : `See more (${remaining} more)`}
                <ChevronIcon up={showAll} />
              </button>
            </div>
          )}
        </div>
      )}

      {selectedEvent && (
        <SheetModal
          kicker={`AUDIT EVENT #${selectedEvent.event_id}`}
          title={selectedEvent.action.replace(/_/g, ' ')}
          onClose={() => setSelectedEvent(null)}
        >
              <div className="pay-summary">
                <div className="sc-top">
                  <span className="mono">{selectedEvent.entity_id}</span>
                  <span className="pass-txt">VERIFIED</span>
                </div>
                <div className="pay-meta">
                  <div><label>TIMESTAMP (UTC)</label><b>{selectedEvent.ts.replace('T', ' ').slice(0, 19)}</b></div>
                  <div><label>ACTOR</label><b>{selectedEvent.actor_id}</b></div>
                  <div><label>ENTITY TYPE</label><b>{selectedEvent.entity_type || '—'}</b></div>
                  <div>
                    <label>TRANSITION</label>
                    <b>{selectedEvent.new_status ? `${selectedEvent.previous_status || '—'} → ${selectedEvent.new_status}` : '—'}</b>
                  </div>
                </div>
              </div>

              {selectedEvent.evidence_reference && (
                <>
                  <div className="sec-h">Evidence reference</div>
                  <div className="quote-box">{selectedEvent.evidence_reference}</div>
                </>
              )}

              <div className="sec-h">Event payload</div>
              <div className="quote-box" style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                {JSON.stringify(selectedEvent.detail || {}, null, 2)}
              </div>

              {selectedEvent.event_hash && (
                <>
                  <div className="sec-h">SHA-256 Hash</div>
                  <div className="quote-box" style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, wordBreak: 'break-all' }}>
                    {selectedEvent.event_hash}
                  </div>
                </>
              )}

              {(selectedEvent.entity_type || '').toLowerCase() === 'payment' && (
                <div className="btn-row" style={{ marginTop: 16 }}>
                  <button
                    className="btn primary"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => {
                      const targetId = selectedEvent.entity_id;
                      setSelectedEvent(null);
                      onSelectPayment?.(targetId);
                    }}
                  >
                    Inspect {selectedEvent.entity_id} ↗
                  </button>
                </div>
              )}
        </SheetModal>
      )}
    </div>
  );
}

