export const ROLES = [
  { value: 'user1|reviewer', label: 'User 1 · Reviewer' },
  { value: 'user2|controller', label: 'User 2 · Controller' },
  { value: 'user3|drafter', label: 'User 3 · Drafter' },
  { value: 'user4|admin', label: 'User 4 · Admin' },
];

const NUM_LOCALE = 'en-US';

export const currencySymbol = (currency) => {
  if (!currency) return '¤';
  try {
    const parts = new Intl.NumberFormat(NUM_LOCALE, {
      style: 'currency',
      currency,
    }).formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value || currency;
  } catch {
    return currency;
  }
};

export const fmtMoney = (n, currency) => {
  if (!currency) return Number(n || 0).toLocaleString(NUM_LOCALE, { maximumFractionDigits: 2 });
  try {
    return new Intl.NumberFormat(NUM_LOCALE, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(Number(n || 0));
  } catch {
    return `${currency} ${Number(n || 0).toLocaleString(NUM_LOCALE, { maximumFractionDigits: 2 })}`.trim();
  }
};

export const fmtCompact = (n, currency) => {
  const v = Number(n || 0);
  if (Math.abs(v) < 100000 || !currency) {
    return { num: fmtMoney(v, currency), unit: '' };
  }
  try {
    const parts = new Intl.NumberFormat(NUM_LOCALE, {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 2,
    }).formatToParts(v);
    const unit = parts.filter((p) => p.type === 'compact').map((p) => p.value).join('');
    const num = parts.filter((p) => p.type !== 'compact').map((p) => p.value).join('').trim();
    return { num, unit };
  } catch {
    return { num: fmtMoney(v, currency), unit: '' };
  }
};

export async function apiFetch(path, roleValue, opts = {}) {
  const [user, role] = (roleValue || 'user3|drafter').split('|');
  const isForm = opts.body instanceof FormData;
  const headers = {
    'X-User': user,
    'X-Role': role,
    ...(opts.body && !isForm ? { 'Content-Type': 'application/json' } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch('/api' + path, {
    ...opts,
    headers,
    body: opts.body && !isForm ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data));
  }
  return data;
}
