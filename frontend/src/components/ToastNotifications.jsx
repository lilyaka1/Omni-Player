import { useEffect, useRef, useState } from 'react';
import { subscribeToToasts } from '../utils/toast';

const TOAST_DURATION_MS = 4000;
const DEDUPE_WINDOW_MS = 1500;
const MAX_VISIBLE_TOASTS = 5;

export default function ToastNotifications() {
  const [notifications, setNotifications] = useState([]);
  const timers = useRef(new Map());
  const recent = useRef(new Map());

  function dismiss(id) {
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
    setNotifications((current) => current.filter((item) => item.id !== id));
  }

  useEffect(() => {
    const unsubscribe = subscribeToToasts((notification) => {
      const now = Date.now();
      for (const [key, timestamp] of recent.current) {
        if (now - timestamp > DEDUPE_WINDOW_MS) recent.current.delete(key);
      }

      const lastShown = recent.current.get(notification.dedupeKey);
      if (lastShown && now - lastShown <= DEDUPE_WINDOW_MS) return;
      recent.current.set(notification.dedupeKey, now);

      setNotifications((current) => {
        if (current.some((item) => item.dedupeKey === notification.dedupeKey)) return current;
        const next = [...current, notification];
        const removed = next.length > MAX_VISIBLE_TOASTS ? next.shift() : null;
        if (removed) {
          window.clearTimeout(timers.current.get(removed.id));
          timers.current.delete(removed.id);
        }
        return next;
      });

      timers.current.set(
        notification.id,
        window.setTimeout(() => dismiss(notification.id), TOAST_DURATION_MS),
      );
    });

    return () => {
      unsubscribe();
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current.clear();
    };
  }, []);

  return (
    <div id="toast-container" aria-live="polite" aria-relevant="additions">
      {notifications.map((notification) => (
        <div
          className={`toast ${notification.type}`}
          key={notification.id}
          role={notification.type === 'error' ? 'alert' : 'status'}
        >
          <span>{notification.message}</span>
          <button
            className="toast-dismiss"
            type="button"
            onClick={() => dismiss(notification.id)}
            aria-label="Закрыть уведомление"
          >
            <i className="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
