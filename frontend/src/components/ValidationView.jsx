import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { ChevronIcon, RefreshIcon } from './Icons.jsx';
import SheetModal from './SheetModal.jsx';

export default function ValidationView({ roleValue, onSelectPayment, notify }) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const [showAllScen, setShowAllScen] = useState(false);
  const [showAllCtrl, setShowAllCtrl] = useState(false);
  const [selectedScen, setSelectedScen] = useState(null);

  const run = async () => {
    setBusy(true);
    try {
      setRes(await apiFetch('/evaluation', roleValue));
    } catch (e) {
      notify(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    run();
  }, []);

  if (!res) {
    return (
      <div className="workbench">
        <div className="workbench-head">
          <div>
            <div className="overline">BENCHMARK & CONTROLS</div>
            <h3>Rules-only vs. Hybrid benchmark</h3>
          </div>
        </div>
        <div className="sync-loader-wrap" role="status" aria-live="polite">
          <div className="sync-loader-head">
            <div className="sync-spinner" aria-hidden="true">
              <span />
              <span />
              <i />
            </div>
            <div>
              <b>Running live benchmark &amp; controls…</b>
              <small>Executing Rules-Only vs. Hybrid scenarios and financial control checks</small>
            </div>
          </div>
          <div className="val-skel-grid">
            <div className="val-skel" />
            <div className="val-skel" />
            <div className="val-skel" />
            <div className="val-skel" />
          </div>
          <div className="val-grid-2">
            <div className="val-skel tall" />
            <div className="val-skel tall" />
          </div>
        </div>
      </div>
    );
  }

  const R = res.rules_only;
  const H = res.hybrid;
  const passDelta = H.passed - R.passed;
  const scenarios = onlyDiffs
    ? res.scenarios.filter((s) => s.rules_only_status !== s.actual_status || !s.rules_only_passed)
    : res.scenarios;
  const visScen = showAllScen ? scenarios : scenarios.slice(0, 6);
  const visCtrl = showAllCtrl ? res.controls : res.controls.slice(0, 6);

  const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <div className="overline">BENCHMARK & CONTROLS</div>
          <h3>Rules-only vs. Hybrid benchmark</h3>
        </div>
        <button className="btn primary" disabled={busy} onClick={run}>
          <RefreshIcon /> {busy ? 'Running…' : 'Re-run benchmark'}
        </button>
      </div>

      {/* 4 Minimalist Bento Summary Cards */}
      <div className="val-kpis">
        <div className="val-kpi">
          <small>HYBRID PASS RATE</small>
          <b>
            {H.passed}<span>/{H.scenarios}</span>
          </b>
          <em>{passDelta > 0 ? `+${passDelta} over rules-only` : 'Matches rules-only'}</em>
        </div>
        <div className="val-kpi">
          <small>CLEAN-MATCH RECALL</small>
          <b>{pct(H.recall)}</b>
          <em>vs {pct(R.recall)} rules-only baseline</em>
        </div>
        <div className="val-kpi">
          <small>UNSAFE SUGGESTIONS</small>
          <b>{H.unsafe_clean_suggestions}</b>
          <em>Precision {pct(H.precision)} · 0 auto-posted</em>
        </div>
        <div className="val-kpi">
          <small>CONTROL SUITE</small>
          <b>
            {res.controls_passed}<span>/{res.controls_total}</span>
          </b>
          <em>{res.controls_passed === res.controls_total ? 'All controls verified' : 'Check failures'}</em>
        </div>
      </div>

      {/* Side-by-side comparison */}
      <div className="val-grid-2">
        <div className="ice-panel">
          <div className="ice-panel-head">
            <h4>Rules-only baseline</h4>
            <span>{R.passed}/{R.scenarios} passed</span>
          </div>
          <div className="val-list">
            <div className="val-row"><span>Clean-suggestion precision</span><b>{pct(R.precision)}</b></div>
            <div className="val-row"><span>Clean-suggestion recall</span><b>{pct(R.recall)}</b></div>
            <div className="val-row"><span>Unsafe clean suggestions</span><b>{R.unsafe_clean_suggestions}</b></div>
            <div className="val-row"><span>Risky cases escalated</span><b>{R.risky_escalated}/{R.risky_cases}</b></div>
            <div className="val-row"><span>Ambiguous escalated</span><b>{R.ambiguous_escalation}</b></div>
            <div className="val-row"><span>Duplicate imports caught</span><b>{R.duplicates_caught}</b></div>
          </div>
        </div>

        <div className="ice-panel val-highlight">
          <div className="ice-panel-head">
            <h4>Hybrid (Rules + AI Evidence)</h4>
            <span className="pass-txt">{H.passed}/{H.scenarios} passed</span>
          </div>
          <div className="val-list">
            <div className="val-row"><span>Clean-suggestion precision</span><b>{pct(H.precision)}</b></div>
            <div className="val-row"><span>Clean-suggestion recall</span><b className="pass-txt">{pct(H.recall)}</b></div>
            <div className="val-row"><span>Unsafe clean suggestions</span><b className="pass-txt">{H.unsafe_clean_suggestions}</b></div>
            <div className="val-row"><span>Risky cases escalated</span><b>{H.risky_escalated}/{H.risky_cases}</b></div>
            <div className="val-row"><span>Ambiguous escalated</span><b>{H.ambiguous_escalation}</b></div>
            <div className="val-row"><span>Duplicate imports caught</span><b>{H.duplicates_caught}</b></div>
          </div>
        </div>
      </div>

      {/* Control Tests Bento Grid */}
      <div className="ice-panel" style={{ marginTop: 14 }}>
        <div className="ice-panel-head">
          <h4>Financial & Security Controls</h4>
          <span className="pass-txt">{res.controls_passed}/{res.controls_total} PASSED</span>
        </div>
        <div className="ctrl-grid">
          {visCtrl.map((c, i) => (
            <div className="ctrl-item" key={i}>
              <span className={c.passed ? 'ctrl-badge pass' : 'ctrl-badge fail'}>
                {c.passed ? '✓' : '✕'}
              </span>
              <div>
                <div className="ctrl-name">{c.name}</div>
                {c.detail && <div className="ctrl-detail">{c.detail}</div>}
              </div>
            </div>
          ))}
        </div>
        {res.controls.length > 6 && (
          <div className="ice-see-more">
            <button className="btn" onClick={() => setShowAllCtrl((s) => !s)}>
              {showAllCtrl ? 'Show less' : `See more (${res.controls.length - visCtrl.length} more)`}
              <ChevronIcon up={showAllCtrl} />
            </button>
          </div>
        )}
      </div>

      {/* Scenario Breakdown */}
      <div className="ice-panel" style={{ marginTop: 14 }}>
        <div className="ice-panel-head">
          <h4>Scenario Breakdown ({scenarios.length})</h4>
          <label className="diff-toggle">
            <input
              type="checkbox"
              checked={onlyDiffs}
              onChange={(e) => {
                setOnlyDiffs(e.target.checked);
                setShowAllScen(false);
              }}
            />
            Show only Hybrid improvements
          </label>
        </div>
        <div className="data-table-wrap desktop-only-table">
          <table className="data-table">
            <thead>
              <tr>
                <th>PAYMENT</th>
                <th>CATEGORY</th>
                <th>SCENARIO</th>
                <th>EXPECTED</th>
                <th>RULES-ONLY</th>
                <th>HYBRID</th>
                <th>RESULT</th>
              </tr>
            </thead>
            <tbody>
              {visScen.map((s) => (
                <tr
                  key={s.payment_id}
                  className="clickable-row"
                  onClick={() => onSelectPayment?.(s.payment_id)}
                  title={`Inspect ${s.payment_id}`}
                >
                  <td className="mono">{s.payment_id} ↗</td>
                  <td>{s.category}</td>
                  <td>{s.scenario}</td>
                  <td className="mono">{s.expected_status}</td>
                  <td className="mono">
                    {s.rules_only_status} {!s.rules_only_passed && <span className="fail-txt">✗</span>}
                  </td>
                  <td className="mono">{s.actual_status}</td>
                  <td className={s.passed ? 'pass-txt' : 'fail-txt'}>
                    {s.passed ? 'PASS' : `FAIL (${s.reasons.join('; ')})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mobile-card-list">
          {visScen.map((s) => (
            <button
              key={s.payment_id}
              className="m-row-card"
              onClick={() => setSelectedScen(s)}
            >
              <div className="m-row-top">
                <span className="mono">{s.payment_id}</span>
                <span className={s.passed ? 'pass-txt' : 'fail-txt'}>
                  {s.passed ? 'PASS' : 'FAIL'}
                </span>
              </div>
              <div className="m-row-title">{s.scenario}</div>
              <div className="m-row-foot">
                <span>{s.actual_status}</span>
                <span className="m-row-cta">Compare ↗</span>
              </div>
            </button>
          ))}
        </div>
        {scenarios.length > 6 && (
          <div className="ice-see-more">
            <button className="btn" onClick={() => setShowAllScen((s) => !s)}>
              {showAllScen ? 'Show less' : `See more (${scenarios.length - visScen.length} more)`}
              <ChevronIcon up={showAllScen} />
            </button>
          </div>
        )}
      </div>

      {selectedScen && (
        <SheetModal
          kicker="BENCHMARK SCENARIO"
          title={selectedScen.payment_id}
          onClose={() => setSelectedScen(null)}
        >
              <div className="pay-summary">
                <div className="sc-top">
                  <span className="mono">{selectedScen.category}</span>
                  <span className={selectedScen.passed ? 'pass-txt' : 'fail-txt'}>
                    {selectedScen.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--navy)', marginTop: 6 }}>
                  {selectedScen.scenario}
                </div>
                <div className="pay-meta">
                  <div><label>EXPECTED</label><b>{selectedScen.expected_status}</b></div>
                  <div>
                    <label>RULES-ONLY</label>
                    <b>{selectedScen.rules_only_status} {selectedScen.rules_only_passed ? '✓' : '✗'}</b>
                  </div>
                  <div><label>HYBRID (AI)</label><b>{selectedScen.actual_status}</b></div>
                  <div><label>OUTCOME</label><b>{selectedScen.passed ? 'Matched expected' : 'Mismatch'}</b></div>
                </div>
              </div>

              {selectedScen.reasons?.length > 0 && (
                <>
                  <div className="sec-h">Notes</div>
                  <div className="warn-box">{selectedScen.reasons.join('; ')}</div>
                </>
              )}

              <div className="btn-row" style={{ marginTop: 16 }}>
                <button
                  className="btn primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => {
                    const targetId = selectedScen.payment_id;
                    setSelectedScen(null);
                    onSelectPayment?.(targetId);
                  }}
                >
                  Inspect {selectedScen.payment_id} ↗
                </button>
              </div>
        </SheetModal>
      )}
    </div>
  );
}
