export const ROLES = [
  { value: 'user1|reviewer', label: 'User 1 · Reviewer' },
  { value: 'user2|controller', label: 'User 2 · Controller' },
  { value: 'user3|drafter', label: 'User 3 · Drafter' },
];

export const fmtMoney = (n, currency = 'INR') => {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency || 'INR',
      maximumFractionDigits: 2,
    }).format(Number(n || 0));
  } catch {
    return `${currency || ''} ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`.trim();
  }
};

export const fmtCompact = (n, currency = 'INR') => {
  const v = Number(n || 0);
  if (currency === 'INR' && v >= 100000) return { num: `₹${(v / 100000).toFixed(2)}`, unit: 'L' };
  return { num: fmtMoney(v, currency), unit: '' };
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
