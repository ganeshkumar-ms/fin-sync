import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api';
import { SendIcon } from './Icons.jsx';

export default function ChatWidget({ payments = [], roleValue, onOpenPayment }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      text: 'Ask me about any payment, conflict, or reconciliation status. I can explain evidence and surface exceptions — approval and posting always stay in finance control.',
      payment_ids: [],
    },
  ]);
  const endRef = useRef();

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  const reviewSample = payments.find((p) => p.status === 'NEEDS_REVIEW')?.payment_id;
  const bundledSample = payments.find((p) => (p.top_invoices || []).length > 1)?.payment_id;
  const prompts = [
    'Summarize awaiting review',
    reviewSample ? `Why is ${reviewSample} in review?` : 'Which payments need review?',
    bundledSample ? `Explain ${bundledSample}` : 'Show duplicate blocks',
  ];

  const send = async (text) => {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    const nextHistory = [...messages, { role: 'user', text: q, payment_ids: [] }];
    setMessages(nextHistory);
    setInput('');
    setBusy(true);
    try {
      const r = await apiFetch('/chat', roleValue, {
        method: 'POST',
        body: {
          message: q,
          history: nextHistory.slice(-6).map((m) => ({ role: m.role, text: m.text })),
        },
      });
      setMessages((prev) => [...prev, { role: 'assistant', text: r.reply, payment_ids: r.payment_ids || [] }]);
    } catch (e) {
      setMessages((prev) => [...prev, { role: 'assistant', text: `Error: ${e.message}`, payment_ids: [] }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat-root">
      {open && (
        <div className="chat-panel" role="dialog" aria-label="Fin Sync Assistant">
          <div className="chat-head">
            <div className="chat-head-left">
              <span className="chat-dot" />
              <div>
                <b>Fin Sync Assistant</b>
                <small>Read-only evidence guide</small>
              </div>
            </div>
            <button className="chat-close" onClick={() => setOpen(false)} aria-label="Close chat">
              ×
            </button>
          </div>

          <div className="chat-body">
            {messages.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                <div className="chat-bubble">{m.text}</div>
                {m.payment_ids?.length > 0 && (
                  <div className="chat-links">
                    {m.payment_ids.map((pid) => (
                      <button
                        key={pid}
                        className="chat-pid"
                        onClick={() => onOpenPayment(pid)}
                      >
                        Inspect {pid} ↗
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="chat-msg assistant">
                <div className="chat-bubble typing">Analysing live ledger…</div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          <div className="chat-chips">
            {prompts.map((pr) => (
              <button key={pr} type="button" onClick={() => send(pr)} disabled={busy}>
                {pr}
              </button>
            ))}
          </div>

          <form
            className="chat-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about a payment or conflict…"
              disabled={busy}
            />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send message">
              <SendIcon />
            </button>
          </form>
        </div>
      )}

      <button
        className={`chat-fab ${open ? 'open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? 'Close assistant' : 'Open Fin Sync Assistant'}
      >
        {open ? (
          <span style={{ fontSize: 20, lineHeight: 1 }}>×</span>
        ) : (
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        )}
      </button>
    </div>
  );
}
