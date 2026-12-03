const listeners = new Set();
const recentlySent = new Map();
const DEDUPE_WINDOW_MS = 1500;
let nextToastId = 1;

const toastTypes = new Set(['success', 'info', 'warning', 'error']);

export function showToast(message, type = 'info', dedupeKey) {
  const text = String(message || '').trim();
  if (!text) return;

  const normalizedType = toastTypes.has(type) ? type : 'info';
  const key = dedupeKey || `${normalizedType}:${text}`;
  const now = Date.now();
  for (const [recentKey, timestamp] of recentlySent) {
    if (now - timestamp > DEDUPE_WINDOW_MS) recentlySent.delete(recentKey);
  }
  const lastSent = recentlySent.get(key);
  if (lastSent && now - lastSent <= DEDUPE_WINDOW_MS) return false;
  recentlySent.set(key, now);

  const notification = {
    id: nextToastId++,
    message: text,
    type: normalizedType,
    dedupeKey: key,
  };

  listeners.forEach((listener) => listener(notification));
  return true;
}

export function subscribeToToasts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
