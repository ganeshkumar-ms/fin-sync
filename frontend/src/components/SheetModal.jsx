import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export default function SheetModal({ kicker, title, wide = false, onClose, children }) {
  const [full, setFull] = useState(false);
  const dragY = useRef(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const onTouchStart = (e) => {
    dragY.current = e.touches?.[0]?.clientY ?? null;
  };
  const onTouchEnd = (e) => {
    if (dragY.current == null) return;
    const endY = e.changedTouches?.[0]?.clientY ?? dragY.current;
    const delta = endY - dragY.current;
    dragY.current = null;
    if (delta < -36) {
      setFull(true);
    } else if (delta > 60) {
      if (full) setFull(false);
      else onClose?.();
    }
  };

  return createPortal(
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose?.()}>
      <div
        className={`detail-dialog ${wide ? 'upload-dialog' : ''} ${full ? 'fullscreen' : ''}`}
        role="dialog"
        aria-modal="true"
      >
        <div
          className="detail-head"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onClick={(e) => {
            if (e.target === e.currentTarget) setFull((f) => !f);
          }}
        >
          <div>
            {kicker && <small>{kicker}</small>}
            <h2>{title}</h2>
          </div>
          <button type="button" className="close-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="detail-scroll">{children}</div>
      </div>
    </div>,
    document.body
  );
}
