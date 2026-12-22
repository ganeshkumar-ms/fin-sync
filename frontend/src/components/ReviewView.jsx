import React, { useEffect, useState } from 'react';
import { fmtMoney } from '../api';
import { ChevronIcon } from './Icons.jsx';
import PaymentDetail from './PaymentDetail.jsx';

export default function ReviewView({ payments, roleValue, onChanged, onSelectPayment, notify }) {
  const allQueue = payments.filter((p) => ['NEEDS_REVIEW', 'SUGGESTED', 'APPROVED'].includes(p.status));
  const [filter, setFilter] = useState('ALL');
  const queue = filter === 'ALL' ? allQueue : allQueue.filter((p) => p.status === filter);
  const [selectedId, setSelectedId] = useState(queue[0]?.payment_id || null);
  const [showAllMobile, setShowAllMobile] = useState(false);

  useEffect(() => {
    if (!selectedId || !queue.some((p) => p.payment_id === selectedId)) {
      setSelectedId(queue[0]?.payment_id || null);
    }
  }, [payments, filter]);

  const isMobile = () => window.matchMedia('(max-width: 768px)').matches;
  const mobileQueue = showAllMobile ? queue : queue.slice(0, 10);
  const countOf = (st) => allQueue.filter((p) => p.status === st).length;

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <div className="overline">HUMAN-IN-THE-LOOP QUEUE</div>
          <h3>Finance review & controlled posting</h3>
        </div>
        <div className="review-pills" role="tablist" aria-label="Filter review queue">
          {[
            { id: 'ALL', label: 'All', n: allQueue.length },
            { id: 'NEEDS_REVIEW', label: 'Needs review', n: countOf('NEEDS_REVIEW') },
            { id: 'SUGGESTED', label: 'Suggested', n: countOf('SUGGESTED') },
            { id: 'APPROVED', label: 'Approved', n: countOf('APPROVED') },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              className={`rev-pill ${filter === f.id ? 'active' : ''}`}
              onClick={() => {
                setFilter(f.id);
                setShowAllMobile(false);
              }}
            >
              {f.label} <span>{f.n}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="review-split">
        <div className="ice-panel">
          <div className="ice-panel-head">
            <h4>Review queue</h4>
            <span>{queue.length} open</span>
          </div>

          {/* Desktop scrollable queue */}
          <div className="queue-list desktop-only-table">
            {queue.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: '#5f7489', fontSize: 12 }}>
                Queue is empty. Run matching or reload demo data.
              </div>
            ) : (
              queue.map((p) => (
                <button
                  key={p.payment_id}
                  className={`queue-item ${p.payment_id === selectedId ? 'active' : ''}`}
                  onClick={() => setSelectedId(p.payment_id)}
                >
                  <div className="qi-row">
                    <span className="qi-id">{p.payment_id}</span>
                    <span className="qi-amt">{fmtMoney(p.amount, p.currency)}</span>
                  </div>
                  <div className="qi-payer">{p.payer_name}</div>
                  <div className="qi-row">
                    <span className={`sc-status acc-${p.status}`}>{p.status.replace('_', ' ')}</span>
                    {p.top_score != null && (
                      <span className="mono" style={{ fontSize: 10.5 }}>{p.top_score}/100</span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Mobile compact summary list -> tap to open bottom-sheet popup */}
          <div className="mobile-card-list">
            {queue.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#5f7489', fontSize: 12, gridColumn: '1 / -1' }}>
                No payments in this filter.
              </div>
            ) : (
              mobileQueue.map((p) => (
                <button
                  key={p.payment_id}
                  className="m-row-card"
                  onClick={() => {
                    setSelectedId(p.payment_id);
                    if (isMobile()) onSelectPayment?.(p.payment_id);
                  }}
                >
                  <div className="m-row-top">
                    <span className="mono">{p.payment_id}</span>
                    <span className={`sc-status acc-${p.status}`}>{p.status.replace('_', ' ')}</span>
                  </div>
                  <div className="m-row-title">{p.payer_name}</div>
                  <div className="m-row-foot">
                    <b>{fmtMoney(p.amount, p.currency)}</b>
                    <span className="m-row-cta">Review ↗</span>
                  </div>
                </button>
              ))
            )}
          </div>
          {queue.length > 10 && (
            <div className="ice-see-more mobile-only-bar">
              <button className="btn" onClick={() => setShowAllMobile((s) => !s)}>
                {showAllMobile ? 'Show less' : `See more (${queue.length - 10} more)`}
                <ChevronIcon up={showAllMobile} />
              </button>
            </div>
          )}
        </div>

        <div className="ice-panel review-detail-pane" style={{ padding: 20 }}>
          {selectedId ? (
            <PaymentDetail
              paymentId={selectedId}
              roleValue={roleValue}
              onChanged={onChanged}
              notify={notify}
            />
          ) : (
            <div style={{ padding: 40, textAlign: 'center', color: '#5f7489' }}>
              Select a payment from the queue to review its evidence and decide.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
