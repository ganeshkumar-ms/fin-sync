import React, { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import SheetModal from './SheetModal.jsx';

const todayIso = () => new Date().toISOString().slice(0, 10);
const plus30Iso = () => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

export default function CreateInvoiceModal({ open, defaultCurrency, roleValue, onClose, onCreated, notify }) {
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    invoice_id: '',
    customer_id: '',
    customer_name: '',
    original_amount: '',
    currency: defaultCurrency || '',
    issue_date: todayIso(),
    due_date: plus30Iso(),
    virtual_account: '',
  });

  useEffect(() => {
    if (open) {
      setForm({
        invoice_id: '',
        customer_id: '',
        customer_name: '',
        original_amount: '',
        currency: defaultCurrency || '',
        issue_date: todayIso(),
        due_date: plus30Iso(),
        virtual_account: '',
      });
    }
  }, [open, defaultCurrency]);

  if (!open) return null;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await apiFetch('/invoices', roleValue, {
        method: 'POST',
        body: { ...form, original_amount: Number(form.original_amount) },
      });
      notify(`Invoice ${created.invoice_id} created.`);
      onCreated?.();
      onClose?.();
    } catch (err) {
      notify(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SheetModal kicker="RECEIVABLES LEDGER" title="Create new invoice" onClose={onClose}>
      <form className="inv-form" onSubmit={submit}>
        <div className="inv-form-grid">
          <label>
            <span>INVOICE ID *</span>
            <input
              required
              value={form.invoice_id}
              onChange={(e) => setForm({ ...form, invoice_id: e.target.value })}
              placeholder="Enter invoice ID"
            />
          </label>
          <label>
            <span>CUSTOMER ID *</span>
            <input
              required
              value={form.customer_id}
              onChange={(e) => setForm({ ...form, customer_id: e.target.value })}
              placeholder="Enter customer ID"
            />
          </label>
          <label className="inv-span-2">
            <span>CUSTOMER NAME *</span>
            <input
              required
              value={form.customer_name}
              onChange={(e) => setForm({ ...form, customer_name: e.target.value })}
              placeholder="Enter customer name"
            />
          </label>
          <label>
            <span>AMOUNT *</span>
            <input
              required
              type="number"
              step="0.01"
              min="0.01"
              value={form.original_amount}
              onChange={(e) => setForm({ ...form, original_amount: e.target.value })}
              placeholder="0.00"
            />
          </label>
          <label>
            <span>CURRENCY (ISO) *</span>
            <input
              required
              maxLength={3}
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
              placeholder="ISO code"
            />
          </label>
          <label>
            <span>ISSUE DATE *</span>
            <input
              required
              type="date"
              value={form.issue_date}
              onChange={(e) => setForm({ ...form, issue_date: e.target.value })}
            />
          </label>
          <label>
            <span>DUE DATE *</span>
            <input
              required
              type="date"
              value={form.due_date}
              onChange={(e) => setForm({ ...form, due_date: e.target.value })}
            />
          </label>
          <label className="inv-span-2">
            <span>VIRTUAL ACCOUNT (OPTIONAL)</span>
            <input
              value={form.virtual_account}
              onChange={(e) => setForm({ ...form, virtual_account: e.target.value })}
              placeholder="Optional virtual account"
            />
          </label>
        </div>
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button type="submit" className="btn primary" disabled={busy} style={{ width: '100%', justifyContent: 'center' }}>
            {busy ? 'Creating…' : 'Create invoice'}
          </button>
        </div>
      </form>
    </SheetModal>
  );
}
