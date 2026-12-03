import React, { useEffect, useRef } from 'react';
import useTrackStatus from '../hooks/useTrackStatus';
import { notifyTrackAction } from '../utils/trackActions';

const STATUS_LABELS = {
  queued: 'В очереди',
  downloading: 'Скачивание…',
  processing: 'Обработка…',
  failed: 'Ошибка',
};

export default function TrackStatus({
  trackId,
  initialStatus = null,
  initialProgress = null,
  notifyOnReady = false,
  title,
}) {
  const { status, progress } = useTrackStatus(trackId);
  const s = status ?? initialStatus;
  const p = progress ?? initialProgress;
  const previousStatusRef = useRef({ trackId, status: initialStatus });

  useEffect(() => {
    let previous = previousStatusRef.current;
    if (previous.trackId !== trackId) {
      previousStatusRef.current = { trackId, status: initialStatus };
      return;
    }
    if (notifyOnReady && s === 'ready' && previous.status && previous.status !== 'ready') {
      notifyTrackAction('trackReady', { title: title || 'Трек' });
    }
    previousStatusRef.current = { trackId, status: s ?? initialStatus };
  }, [trackId, initialStatus, notifyOnReady, s, title]);

  if (!s || s === 'ready') return null;

  return (
    <div className={`track-status status-${s}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="status-label" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        {STATUS_LABELS[s] || s}
      </span>
      {(['downloading', 'processing'].includes(s) && typeof p === 'number') && (
        <div className="status-progress" style={{ width: 120, height: 6, background: 'rgba(0,0,0,0.06)', borderRadius: 3 }}>
          <div style={{ width: `${Math.max(0, Math.min(100, p))}%`, height: '100%', background: 'var(--accent)', borderRadius: 3 }} />
        </div>
      )}
    </div>
  );
}
