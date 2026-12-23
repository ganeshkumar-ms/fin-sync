import React, { useEffect, useRef, useState } from 'react';
import { ROLES } from '../api';
import { ChevronIcon } from './Icons.jsx';

const ROLE_META = {
  'user1|reviewer': { code: 'U1', name: 'User 1', role: 'Reviewer', desc: 'Approve & reject proposals' },
  'user2|controller': { code: 'U2', name: 'User 2', role: 'Controller', desc: 'Post & reverse ledger' },
  'user3|drafter': { code: 'U3', name: 'User 3', role: 'Drafter', desc: 'Upload & inspect only' },
  'user4|admin': { code: 'U4', name: 'User 4', role: 'Admin', desc: 'Validation & Live Ledger DB' },
};

export default function RoleSwitcher({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const active = ROLE_META[value] || ROLE_META[ROLES[0].value];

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

  return (
    <div className={`role-sw ${open ? 'open' : ''}`} ref={rootRef}>
      <button
        type="button"
        className="role-sw-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch active role"
      >
        <span className="role-sw-avatar">{active.code}</span>
        <span className="role-sw-text">
          <b>{active.name}</b>
          <small>{active.role}</small>
        </span>
        <span className="role-sw-chev">
          <ChevronIcon up={open} />
        </span>
      </button>

      {open && (
        <div className="role-sw-menu" role="listbox" aria-label="Select role">
          <div className="role-sw-menu-head">ACTIVE PERSONA</div>
          {ROLES.map((r) => {
            const m = ROLE_META[r.value];
            const isSel = r.value === value;
            return (
              <button
                key={r.value}
                type="button"
                role="option"
                aria-selected={isSel}
                className={`role-sw-opt ${isSel ? 'active' : ''}`}
                onClick={() => {
                  onChange(r.value);
                  setOpen(false);
                }}
              >
                <span className="role-sw-avatar">{m.code}</span>
                <span className="role-sw-opt-body">
                  <b>
                    {m.name} <em>· {m.role}</em>
                  </b>
                  <small>{m.desc}</small>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
