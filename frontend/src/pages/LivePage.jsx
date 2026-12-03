import { getImageUrl } from '../utils/image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { clearToken, getToken } from '../utils/auth';
import { createRoomWebSocket } from '../utils/roomWebSocket';
import { showToast } from '../utils/toast';
import { notifyTrackAction } from '../utils/trackActions';

function fmtSec(s) {
  const v = Math.max(0, Math.floor(Number(s) || 0));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}

function normalizeTrackMeta(track) {
  const next = { ...(track || {}) };
  const title = String(next.title || '').trim();
  const artist = String(next.artist || '').trim();

  // Always try to split "Artist – Track" from the title, even if artist is already set.
  // This handles cases like "MAYOT – Забывай" where artist may be unknown/empty.
  for (const sep of [' — ', ' – ', ' - ']) {
    if (!title.includes(sep)) continue;
    const [left, ...rest] = title.split(sep);
    const right = rest.join(sep).trim();
    if (left.trim() && right) return { ...next, artist: left.trim(), title: right };
  }

  // Fall back to provided artist if it is meaningful
  const unknownArtists = ['', 'unknown', 'неизвестно', '—', '-'];
  if (!unknownArtists.includes(artist.toLowerCase())) return next;

  return next;
}

export default function LivePage() {
  const initialRoomId = useMemo(() => new URLSearchParams(window.location.search).get('room_id'), []);
  const [token, setToken] = useState(getToken());
  const [currentUser, setCurrentUser] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [selectedRoomId, setSelectedRoomId] = useState(initialRoomId || '');
  const [connected, setConnected] = useState(false);
  const [roomStatus, setRoomStatus] = useState('Не подключены');
  const [isRoomPlaying, setIsRoomPlaying] = useState(false);
  const [statusText, setStatusText] = useState('Статус: не активно');
  const [queue, setQueue] = useState([]);
  const [nowPlayingId, setNowPlayingId] = useState(null);
  const [nowPlaying, setNowPlaying] = useState(null);
  const [startedAtMs, setStartedAtMs] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [addingTrackId, setAddingTrackId] = useState(null);
  const [chatText, setChatText] = useState('');
  const [chatMessages, setChatMessages] = useState([]);
  const wsRef = useRef(null);
  const connectedRoomIdRef = useRef(null);
  const dragSourceIdRef = useRef(null);
  const lastRoomStateRef = useRef(null);
  const connectionEstablishedRef = useRef(false);
  const intentionalCloseRef = useRef(false);
  const connectionGenerationRef = useRef(0);
  const pendingMoveToFirstRef = useRef(false);

  useEffect(() => {
    // Всегда загружаем комнаты (не требуют авторизации)
    fetch('/rooms/')
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        const allRooms = data.rooms || data;
        setRooms(Array.isArray(allRooms) ? allRooms : []);
      })
      .catch(() => {});

    // Если есть токен - загружаем юзера
    if (!token) return;

    fetch('/auth/me', { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok) {
          clearToken();
          setToken(null);
          return;
        }
        const user = await res.json();
        setCurrentUser(user);
      })
      .catch(() => {});
  }, [token]);

  useEffect(() => {
    const ws = wsRef.current;
    if (ws && connectedRoomIdRef.current !== Number(selectedRoomId)) {
      connectionGenerationRef.current += 1;
      intentionalCloseRef.current = true;
      ws.close('room-selection-changed');
      wsRef.current = null;
      connectedRoomIdRef.current = null;
    }

    setConnected(false);
    setRoomStatus('Не подключены');
    setIsRoomPlaying(false);
    setStatusText('Статус: не активно');
    setQueue([]);
    setNowPlaying(null);
    setNowPlayingId(null);
    setStartedAtMs(0);
    setDurationSec(0);
    setChatMessages([]);
    lastRoomStateRef.current = null;
    if (!selectedRoomId) {
      return;
    }
    loadQueue(selectedRoomId);
  }, [selectedRoomId]);

  useEffect(() => {
    if (!startedAtMs) {
      setElapsedSec(0);
      return undefined;
    }

    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    };

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAtMs]);

  useEffect(() => () => {
    const ws = wsRef.current;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      connectionGenerationRef.current += 1;
      intentionalCloseRef.current = true;
      try { ws.close('live-page-unmount'); } catch {}
    }
  }, []);

  function authHeaders(withJson = false) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (withJson) headers['Content-Type'] = 'application/json';
    return headers;
  }

  async function loadQueue(roomId) {
    if (!roomId || !token) return;
    try {
      const res = await fetch(`/stream/queue/${roomId}`, { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      setQueue((data.tracks || data || []).map(normalizeTrackMeta));
    } catch {
      // noop
    }
  }

  function getTrackQueueStatus(track) {
    const queueState = String(track?.queue_state || '').toLowerCase();
    const assetStatus = String(track?.asset_status || '').toLowerCase();
    const state = queueState || assetStatus;
    const isDownloading = ['waiting_download', 'processing', 'pending', 'generating', 'downloading', 'queued'].includes(state);
    const isFailed = ['failed', 'error'].includes(state);
    const isReady = ['ready', 'playing', 'played', 'skipped'].includes(state);

    return {
      key: isFailed ? 'failed' : (isDownloading || !isReady ? 'downloading' : 'ready'),
      label: isFailed ? 'Ошибка загрузки' : (isDownloading ? 'Скачивается' : (isReady ? 'Готово' : 'Проверяем доступность')),
    };
  }

  function buildRoomTrackPayload(track) {
    return normalizeTrackMeta({
      source: track.source || (track.source_track_id ? 'soundcloud' : 'youtube'),
      source_track_id: track.source_track_id || track.track_page_url || track.page_url || String(track.id || ''),
      title: track.title || 'Без названия',
      artist: track.artist || 'Unknown',
      duration: Number(track.duration) || 0,
      stream_url: track.stream_url || track.url || '',
      thumbnail: track.thumbnail || track.thumb_url || null,
      genre: track.genre || null,
    });
  }

  function getTrackIdentity(track) {
    return `${track?.source || 'soundcloud'}:${track?.source_track_id || track?.id || ''}`;
  }

  function isTrackReadyForQueue(track) {
    const status = String(track?.download_status || track?.status || '').toLowerCase();
    const stream = String(track?.stream_url || track?.url || '').trim();
    if (status && ['pending', 'generating', 'downloading', 'queued'].includes(status)) return false;
    if (!stream || stream === 'pending://local-upload') return false;
    return true;
  }

  async function addTrackToEnd(track) {
    if (!selectedRoomId) return;

    const trackKey = getTrackIdentity(track);
    const existingIdx = queue.findIndex((item) => getTrackIdentity(item) === trackKey);

    if (existingIdx >= 0) {
      const nextQueue = [
        ...queue.slice(0, existingIdx),
        ...queue.slice(existingIdx + 1),
        queue[existingIdx],
      ];
      const sent = wsSend({
        type: 'reorder_queue',
        order: nextQueue.map((item) => item.id),
      });
      if (sent) {
        setQueue(nextQueue);
        showToast('Трек уже в очереди — перемещаю его в конец', 'info');
      }
      return;
    }

    const payload = buildRoomTrackPayload(track);
    setAddingTrackId(trackKey);
    showToast('Добавляю трек в очередь…', 'info');
    try {
      const res = await fetch(`/rooms/${selectedRoomId}/tracks`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 409) notifyTrackAction('queueDuplicate');
        else if (res.status === 404) notifyTrackAction('roomNotFound');
        else if (res.status === 403) notifyTrackAction('roomForbidden');
        else showToast(err.detail || 'Ошибка добавления трека', res.status === 422 ? 'warning' : 'error');
        return;
      }

      notifyTrackAction('queueAdded');
      await loadQueue(selectedRoomId);
      if (searchQuery.trim()) {
        setSearchResults((prev) => prev.filter((item) => getTrackIdentity(item) !== trackKey));
      }
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setAddingTrackId(null);
    }
  }

  async function createRoom() {
    if (!token) {
      window.location.replace('/login');
      return;
    }
    const name = window.prompt('Название:');
    if (!name || !name.trim()) return;

    try {
      const res = await fetch('/rooms/', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ name: name.trim(), description: '' }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        showToast(error.detail || 'Не удалось создать комнату', 'error');
        return;
      }
      const room = await res.json();
      setRooms((prev) => [...prev, room]);
      setSelectedRoomId(String(room.id));
    } catch {
      notifyTrackAction('playbackOffline');
    }
  }

  function onRoomState(data) {
    const state = data?.data || data;
    if (!state) return;

    if (state.current_track) {
      setNowPlaying(state.current_track);
      setNowPlayingId(state.current_track.id || null);
      setDurationSec(Number(state.current_track.duration) || 0);
      setStartedAtMs(Date.now() - (Number(state.position) || 0) * 1000);
    } else {
      setNowPlaying(null);
      setNowPlayingId(null);
      setStartedAtMs(0);
      setDurationSec(0);
    }

    if (typeof state.is_playing === 'boolean') {
      setIsRoomPlaying(state.is_playing);
      setStatusText(state.is_playing ? 'Статус: активно' : 'Статус: не активно');
    }
  }

  function connectRoom() {
    const roomId = Number(selectedRoomId);
    if (!roomId) {
      showToast('Сначала выберите комнату', 'warning');
      return;
    }
    if (!token) {
      window.location.replace('/login');
      return;
    }

    const generation = ++connectionGenerationRef.current;
    connectionEstablishedRef.current = false;
    const prev = wsRef.current;
    if (prev && (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING)) {
      intentionalCloseRef.current = true;
      try { prev.close(1000, 'reconnect'); } catch {}
    }

    const ws = createRoomWebSocket({
      roomId,
      token,
      onOpen: () => {
      if (generation !== connectionGenerationRef.current) return;
      if (connectionEstablishedRef.current) notifyTrackAction('roomReconnected');
      connectionEstablishedRef.current = true;
      intentionalCloseRef.current = false;
      connectedRoomIdRef.current = roomId;
      setConnected(true);
      setRoomStatus(`Подключены: комната ${roomId}`);
      loadQueue(roomId);
      },

      onClose: () => {
      if (generation !== connectionGenerationRef.current) return;
      connectedRoomIdRef.current = null;
      setConnected(false);
      setRoomStatus('Отключены');
      if (connectionEstablishedRef.current && !intentionalCloseRef.current) {
        notifyTrackAction('roomDisconnected');
      }
      intentionalCloseRef.current = false;
      },

      onMessage: (payload, msg) => {

      if (msg.type === 'room_state') {
        lastRoomStateRef.current = payload;
        onRoomState(payload);
      }

      if (msg.type === 'error') {
        if (payload.command === 'reorder_queue') {
          pendingMoveToFirstRef.current = false;
          loadQueue(selectedRoomId);
        }
        const reason = String(payload.message || payload.reason || '').toLowerCase();
        if (reason.includes('track') && reason.includes('not found')) notifyTrackAction('playbackNotFound');
        else if (reason.includes('not_ready') || reason.includes('not ready')) notifyTrackAction('playbackLoading');
        else if (reason.includes('unavailable')) notifyTrackAction('playbackUnavailable');
        else if (reason.includes('not found')) notifyTrackAction('roomNotFound');
        else if (reason.includes('full')) notifyTrackAction('roomFull');
        else if (reason.includes('already')) notifyTrackAction('roomAlreadyJoined');
        else if (reason.includes('permission') || reason.includes('authoriz') || reason.includes('owner') || reason.includes('admin')) notifyTrackAction('roomForbidden');
        else showToast(payload.message || payload.reason || 'Команда не выполнена', 'error');
      }

      if (msg.type === 'chat') {
        setChatMessages((prev) => [...prev, { user: payload.user || '?', content: payload.content || '' }]);
      }

      if (msg.type === 'chat_history' && Array.isArray(payload.messages || payload)) {
        const messages = payload.messages || payload;
        setChatMessages(messages.map((m) => ({ user: m.username || m.user || '?', content: m.message || m.content || '' })));
      }

      if (msg.type === 'track_changed') {
        if (
          payload.changed_by_user_id != null
          && currentUser?.id != null
          && Number(payload.changed_by_user_id) !== Number(currentUser.id)
        ) {
          notifyTrackAction('roomTrackChanged');
        }
        if (payload.track || payload.current_track) {
          // started_at — UNIX timestamp от сервера, используем для точной синхронизации
          const track = payload.track || payload.current_track;
          const startedAt = Number(track.started_at);
          setNowPlaying(track);
          setNowPlayingId(track.id || null);
          setStartedAtMs(
            Number.isFinite(startedAt) && startedAt > 0
              ? startedAt * 1000  // сервер шлёт секунды → JS ожидает миллисекунды
              : Date.now()
          );
          setDurationSec(Number(track.duration) || 0);
          if (typeof payload.is_playing === 'boolean') {
            setIsRoomPlaying(payload.is_playing);
            setStatusText(payload.is_playing ? 'Статус: активно' : 'Статус: не активно');
          }
          // Не удаляем текущий трек — очередь показывает все треки, nowPlayingId выделяет играющий
        } else {
          setNowPlaying(null);
          setNowPlayingId(null);
          setStartedAtMs(0);
          setDurationSec(0);
          setIsRoomPlaying(false);
          setStatusText('Статус: не активно');
        }
      }

      if (msg.type === 'track_change' && payload?.current_track) {
        const startedAt = Number(payload.current_track.started_at);
        setNowPlaying(payload.current_track);
        setNowPlayingId(payload.current_track.id || null);
        setStartedAtMs(
          Number.isFinite(startedAt) && startedAt > 0
            ? startedAt * 1000
            : Date.now()
        );
        setDurationSec(Number(payload.current_track.duration) || 0);
        if (typeof payload.is_playing === 'boolean') {
          setIsRoomPlaying(payload.is_playing);
          setStatusText(payload.is_playing ? 'Статус: активно' : 'Статус: не активно');
        }
        // Не удаляем текущий трек — очередь показывает все треки, nowPlayingId выделяет играющий
      }

      if (msg.type === 'queue_updated') {
        if (Array.isArray(payload.queue)) {
          setQueue(payload.queue.map(normalizeTrackMeta));
        } else if (lastRoomStateRef.current && Array.isArray(lastRoomStateRef.current.queue)) {
          const lastState = lastRoomStateRef.current;
          setQueue(lastState.queue.map(normalizeTrackMeta));
        } else {
          loadQueue(selectedRoomId);
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'current_track')) {
          const track = payload.current_track;
          setNowPlaying(track || null);
          setNowPlayingId(track?.id || null);
          setStartedAtMs(track ? Date.now() - (Number(payload.position) || 0) * 1000 : 0);
          setDurationSec(Number(track?.duration) || 0);
          const playing = payload.playback_session?.playback_state === 'playing';
          setIsRoomPlaying(playing);
          setStatusText(playing ? 'Статус: активно' : 'Статус: не активно');
        }
        if (
          payload.updated_by_user_id != null
          && currentUser?.id != null
          && Number(payload.updated_by_user_id) !== Number(currentUser.id)
        ) {
          notifyTrackAction('queueUpdatedByOther');
        }
      }

      if (msg.type === 'queue_item_updated') {
        const item = payload?.track_id;
        const state = String(payload?.queue_state || '').toLowerCase();
        setQueue((prev) => prev.map((track) => (
          Number(track.id) === Number(item)
            ? { ...track, queue_state: payload.queue_state }
            : track
        )));
        if (state === 'ready') showToast('Трек успешно загружен и готов к воспроизведению', 'success');
        if (state === 'failed') showToast(payload.error || 'Ошибка загрузки трека', 'error');
      }

      if (msg.type === 'queue_reordered' && Array.isArray(payload.queue)) {
        // Обновляем локальную копию очереди из WS payload
        setQueue(payload.queue.map(normalizeTrackMeta));
        if (
          payload.updated_by_user_id != null
          && currentUser?.id != null
          && Number(payload.updated_by_user_id) !== Number(currentUser.id)
        ) {
          notifyTrackAction('queueUpdatedByOther');
        }
      }

      if (msg.type === 'command_result' && payload.command === 'reorder_queue') {
        if (payload.ok) {
          if (pendingMoveToFirstRef.current) notifyTrackAction('queueMovedFirst');
        } else {
          loadQueue(selectedRoomId);
          showToast(payload.reason || 'Не удалось изменить порядок очереди', 'error');
        }
        pendingMoveToFirstRef.current = false;
      }

      if (msg.type === 'command_result' && payload.command === 'playback_control' && payload.ok) {
        if (payload.action === 'pause') notifyTrackAction('playbackPaused');
        if (payload.action === 'play') notifyTrackAction('playbackStarted');
      }

      if (msg.type === 'playback_stopped') {
        setNowPlaying(null);
        setNowPlayingId(null);
        setStartedAtMs(0);
        setDurationSec(0);
        setIsRoomPlaying(false);
        setStatusText('Статус: не активно');
      }

      if (msg.type === 'room_closed') {
        notifyTrackAction('roomClosed');
        intentionalCloseRef.current = true;
        connectionGenerationRef.current += 1;
        wsRef.current?.close('room-closed');
        setConnected(false);
        setRoomStatus('Комната закрыта');
        setSelectedRoomId('');
      }

      if (msg.type === 'thumbnail_updated' && payload.track_id && payload.thumbnail) {
        setQueue((prev) => prev.map((t) => (t.id === payload.track_id ? { ...t, thumbnail: payload.thumbnail } : t)));
        if (payload.track_id === nowPlayingId && nowPlaying) {
          setNowPlaying({ ...nowPlaying, thumbnail: payload.thumbnail });
        }
      }

      },
    });
    wsRef.current = ws;
  }

  function wsSend(payload) {
    const ws = wsRef.current;
    if (
      !ws
      || ws.readyState !== WebSocket.OPEN
      || connectedRoomIdRef.current !== Number(selectedRoomId)
    ) {
      notifyTrackAction('roomDisconnected');
      return false;
    }
    return ws.send(payload);
  }

  function selectTrack(trackId) {
    const track = queue.find((item) => Number(item.id) === Number(trackId));
    if (!track) {
      notifyTrackAction('playbackNotFound');
      return;
    }
    if (Number(trackId) === Number(nowPlayingId) && isRoomPlaying) {
      notifyTrackAction('playbackAlreadyPlaying');
      return;
    }
    const state = String(track.queue_state || track.status || '').toLowerCase();
    if (['pending', 'generating', 'downloading', 'queued', 'waiting_download', 'processing'].includes(state)) {
      notifyTrackAction('playbackLoading');
      return;
    }
    if (['failed', 'error', 'unavailable'].includes(state)) {
      notifyTrackAction('playbackUnavailable');
      return;
    }
    if (!['ready', 'playing', 'played', 'skipped'].includes(state)) {
      notifyTrackAction('playbackLoading');
      return;
    }
    const ok = wsSend({ type: 'playback_control', action: 'play', track_id: trackId });
    if (!ok) return;
  }

  async function deleteTrack(trackId) {
    if (!selectedRoomId || !token) return;
    try {
      const response = await fetch(`/rooms/${selectedRoomId}/tracks/${trackId}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!response.ok) {
        if (response.status === 404) notifyTrackAction('roomNotFound');
        else if (response.status === 403) notifyTrackAction('roomForbidden');
        else showToast('Не удалось удалить трек из очереди', 'error');
        return;
      }
      setQueue((prev) => prev.filter((t) => t.id !== trackId));
      notifyTrackAction('queueRemoved');
    } catch {
      notifyTrackAction('playbackOffline');
    }
  }

  async function clearQueue() {
    if (!selectedRoomId || !token) return;
    if (!queue.length) {
      notifyTrackAction('queueEmpty');
      return;
    }
    if (!window.confirm('Удалить все треки из очереди?')) return;
    try {
      const response = await fetch(`/rooms/${selectedRoomId}/tracks`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!response.ok) {
        if (response.status === 404) notifyTrackAction('roomNotFound');
        else if (response.status === 403) notifyTrackAction('roomForbidden');
        else showToast('Не удалось очистить очередь', 'error');
        return;
      }
      setQueue([]);
      setNowPlaying(null);
      setNowPlayingId(null);
      setIsRoomPlaying(false);
      setStartedAtMs(0);
      setDurationSec(0);
      setStatusText('Статус: не активно');
      notifyTrackAction('queueCleared');
    } catch {
      notifyTrackAction('playbackOffline');
    }
  }

  function skipNext() {
    if (!queue.length) {
      notifyTrackAction('queueEmpty');
      return;
    }
    const currentIdx = queue.findIndex((t) => t.id === nowPlayingId);
    const next = queue[currentIdx + 1] || queue[0];
    if (next?.id === nowPlayingId) {
      notifyTrackAction('queueNextAlready');
      return;
    }
    if (next) selectTrack(next.id);
  }

  async function doPlay() {
    if (!selectedRoomId) {
      notifyTrackAction('roomDisconnected');
      return;
    }

    if (!nowPlayingId && queue.length) {
      selectTrack(queue[0].id);
      return;
    }

    if (!nowPlayingId) {
      notifyTrackAction('queueEmpty');
      return;
    }

    wsSend({ type: 'playback_control', action: 'play', track_id: nowPlayingId });
  }

  function doPause() {
    wsSend({ type: 'playback_control', action: 'pause' });
  }

  async function doSearch() {
    const q = searchQuery.trim();
    if (!q) return;
    if (!selectedRoomId) {
      showToast('Сначала выберите комнату', 'error');
      return;
    }

    setSearchLoading(true);
    try {
      const res = await fetch(`/rooms/${selectedRoomId}/track-search?q=${encodeURIComponent(q)}&limit=6`, {
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Поиск недоступен');
      setSearchResults(Array.isArray(data.tracks) ? data.tracks : []);
    } catch (error) {
      setSearchResults([]);
      showToast(error.message || 'Не удалось проверить результаты', 'error');
    } finally {
      setSearchLoading(false);
    }
  }

  function addToQueue(track) {
    return addTrackToEnd(track);
  }

  function sendChat() {
    const content = chatText.trim();
    if (!content) return;
    const ok = wsSend({ type: 'chat', content });
    if (ok) setChatText('');
  }

  function queueFlowItems() {
    return queue.map((track) => ({ kind: 'track', ...track }));
  }

  function onDragStart(trackId) {
    dragSourceIdRef.current = trackId;
  }

  async function onDrop(targetId) {
    const sourceId = dragSourceIdRef.current;
    if (!sourceId || sourceId === targetId) return;

    const srcIdx = queue.findIndex((t) => t.id === sourceId);
    const dstIdx = queue.findIndex((t) => t.id === targetId);
    if (srcIdx < 0 || dstIdx < 0) return;

    const next = [...queue];
    const [moved] = next.splice(srcIdx, 1);
    next.splice(dstIdx, 0, moved);

    pendingMoveToFirstRef.current = dstIdx === 0;
    const sent = wsSend({
      type: 'reorder_queue',
      order: next.map((t) => t.id),
    });
    if (!sent) pendingMoveToFirstRef.current = false;
  }

  function doLogout() {
    clearToken();
    setToken(null);
    window.location.replace('/login');
  }

  if (!token) {
    return (
      <div className="live-page">
        <div className="glass glass-primary live-card">
          <h1>Live Admin</h1>
          <p>Для доступа к админ-панели нужна авторизация.</p>
          <button className="btn btn-accent" onClick={() => window.location.replace('/login')}>Войти</button>
        </div>
      </div>
    );
  }


  const searchPanelItems = searchQuery.trim() ? searchResults : queue;
  const isSearchPanelEmpty = searchQuery.trim() ? !searchResults.length : !queue.length;
  const connectedToSelectedRoom = (
    connected && connectedRoomIdRef.current === Number(selectedRoomId)
  );
  return (
    <div className="live-page live-admin-page">
      <div className="live-admin-shell glass glass-primary">
        <header className="live-admin-header">
          <h1>Omni Player - Admin</h1>
          <div className="live-admin-user">
            <span>{currentUser?.username || 'Пользователь'}</span>
            <button className="btn btn-accent" onClick={doLogout}>Выйти</button>
          </div>
        </header>

        <div className="live-admin-main">
          <aside className="live-admin-left">
            <section className="live-admin-section">
              <h3>Комната</h3>
              <select className="input" value={selectedRoomId} onChange={(e) => setSelectedRoomId(e.target.value)}>
                <option value="">- выберите -</option>
                {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <div className="live-admin-row">
                <button className="btn" onClick={connectRoom} disabled={connectedToSelectedRoom}>Подключиться</button>
                <button className="btn btn-accent" onClick={createRoom}>+ Создать</button>
              </div>
              <div className="live-admin-hint">{roomStatus}</div>
            </section>

            <section className="live-admin-section">
              <h3>Комната</h3>
              {selectedRoomId && currentUser && (
                <button
                  className="btn"
                  style={{ background: '#ff5050', color: '#fff', marginTop: 8, width: '100%' }}
                  onClick={async () => {
                    if (!window.confirm('Удалить эту комнату? Это действие необратимо.')) return;
                    if (!token) return;
                    try {
                      const res = await fetch(`/rooms/${selectedRoomId}`, {
                        method: 'DELETE',
                        headers: { Authorization: `Bearer ${token}` },
                      });
                      if (res.ok) {
                        showToast('Комната удалена', 'success');
                        setRooms((prev) => prev.filter((r) => r.id !== Number(selectedRoomId)));
                        setSelectedRoomId('');
                      } else {
                        const err = await res.json().catch(() => ({}));
                        showToast(err.detail || 'Ошибка удаления', 'error');
                      }
                    } catch {
                      showToast('Ошибка сети', 'error');
                    }
                  }}
                >
                  <i className="fa-solid fa-trash-can" /> Удалить комнату
                </button>
              )}
            </section>

            <section className="live-admin-section">
              <h3>Воспроизведение</h3>
              <div className="live-admin-hint">{statusText}</div>
              <div className="live-admin-row">
                <button className="btn" onClick={doPlay} disabled={!connectedToSelectedRoom}>Play</button>
                <button className="btn" onClick={doPause} disabled={!connectedToSelectedRoom}>Pause</button>
              </div>
              <div className="live-admin-row">
                <button className="btn" onClick={skipNext} disabled={!connectedToSelectedRoom}>Следующий</button>
              </div>
            </section>

            <section className="live-admin-section live-admin-queue">
              <div className="live-admin-queue-head">
                <h3>Очередь ({queue.length})</h3>
                <button className="btn" onClick={clearQueue}>Очистить</button>
              </div>
              <div className="live-admin-queue-list">
                {!queue.length && <div className="empty-state"><p>Очередь пуста</p></div>}
                {queueFlowItems().map((t) => (
                  <div
                    key={t.id}
                    className={`live-admin-queue-item ${t.id === nowPlayingId ? 'playing' : ''}`}
                    draggable={connectedToSelectedRoom}
                    onDragStart={() => onDragStart(t.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => onDrop(t.id)}
                  >
                    <span className="drag">☰</span>
                    {t.thumbnail ? <img className="cover" src={getImageUrl(t.thumbnail)} alt="" /> : <div className="cover ph">🎵</div>}
                    <div className="meta">
                      <div className="title">{t.title}</div>
                      <div className="artist">{t.artist || '-'}</div>
                    </div>
                    <button className="btn btn-icon" onClick={() => selectTrack(t.id)} disabled={!connectedToSelectedRoom}><i className="fa-solid fa-play" /></button>
                    <button className="btn btn-icon" onClick={() => deleteTrack(t.id)}><i className="fa-solid fa-xmark" /></button>
                  </div>
                ))}
              </div>
            </section>
          </aside>

          <section className="live-admin-right">
            <div className="live-admin-now glass glass-secondary">
              {nowPlaying?.thumbnail ? <img className="cover" src={getImageUrl(nowPlaying.thumbnail)} alt="" /> : <div className="cover ph">🎵</div>}
              <div className="np-meta">
                <div className="np-title">{nowPlaying?.title || 'Ничего не играет'}</div>
                <div className="np-artist">{nowPlaying?.artist || '-'}</div>
                <div className="np-extra">{nowPlaying?.genre || ''}</div>
                <div className="np-time">{startedAtMs ? `${fmtSec(elapsedSec)}${durationSec ? ` / ${fmtSec(durationSec)}` : ''}` : ''}</div>
              </div>
            </div>

            <div className="live-admin-search glass glass-secondary">
              <div className="live-admin-search-heading">
                <h3>Поиск треков для комнаты</h3>
                <p>Показываются только SoundCloud-треки, для которых сервер подтвердил полный аудиопоток. Это техническая проверка доступности, не проверка лицензии.</p>
              </div>
              <div className="live-admin-row">
                <input
                  className="input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchResults([]);
                  }}
                  placeholder="Поиск на SoundCloud..."
                  onKeyDown={(e) => e.key === 'Enter' && doSearch()}
                />
                <button className="btn btn-accent" onClick={doSearch}>Найти</button>
              </div>

              <div className="live-admin-results">
                {searchLoading && <div className="empty-state"><p>Поиск...</p></div>}
                {!searchLoading && isSearchPanelEmpty && (
                  <div className="empty-state">
                    <p>{searchQuery.trim() ? 'Ничего не найдено' : 'Очередь пуста'}</p>
                  </div>
                )}
                {!searchLoading && searchPanelItems.map((t, idx) => {
                  const shown = normalizeTrackMeta(t);
                  const isSearchResult = Boolean(searchQuery.trim());
                  const status = isSearchResult ? null : getTrackQueueStatus(t);
                  return (
                    <div className="live-admin-result" key={`${shown.id || shown.title}-${idx}`}>
                      {shown.thumbnail ? (
                        <img className="live-admin-result-thumb" src={getImageUrl(shown.thumbnail)} alt="" />
                      ) : (
                        <div className="live-admin-result-thumb live-admin-result-placeholder"><i className="fa-solid fa-music" /></div>
                      )}
                      <div className="meta">
                        <div className="title">{shown.title}</div>
                        <div className="artist">
                          {shown.artist || '-'}
                          {!isSearchResult && status && (
                            <span className={`live-admin-track-status live-admin-track-status-${status.key}`}>
                              {status.label}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        className="btn"
                        disabled={addingTrackId === getTrackIdentity(t)}
                        onClick={() => addTrackToEnd(t)}
                      >
                        {addingTrackId === getTrackIdentity(t) ? 'Добавляем…' : 'В конец очереди'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="live-admin-chat glass glass-secondary">
              <div className="live-admin-chat-messages">
                {!chatMessages.length && <div className="empty-state"><p>Начните разговор</p></div>}
                {chatMessages.map((m, idx) => (
                  <div className="msg" key={`${m.user}-${idx}`}>
                    <span className="u">{m.user}:</span> {m.content}
                  </div>
                ))}
              </div>
              <div className="live-admin-row">
                <input
                  className="input"
                  type="text"
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder="Сообщение..."
                  onKeyDown={(e) => e.key === 'Enter' && sendChat()}
                />
                <button className="btn btn-accent" onClick={sendChat}>Отправить</button>
              </div>
            </div>
          </section>
        </div>
      </div>
      {!connected && selectedRoomId && <div className="room-id-hint"></div>}
    </div>
  );
}
