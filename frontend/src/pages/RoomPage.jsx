import { getImageUrl } from '../utils/image';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import RoomLobby from '../components/RoomLobby';
import Equalizer from '../components/Equalizer';
import AudioManager from '../utils/AudioManager';
import { getToken } from '../utils/auth';
import { createRoomWebSocket } from '../utils/roomWebSocket';
import { clearRoomPlayback, updateRoomPlayback } from '../utils/roomPlaybackStore';
import { showToast } from '../utils/toast';
import { notifyTrackAction } from '../utils/trackActions';

function normalizeTrack(track) {
  const next = { ...(track || {}) };
  const title = String(next.title || '').trim();
  const artist = String(next.artist || '').trim();
  if (artist && !['unknown', '-', '—'].includes(artist.toLowerCase())) return next;

  for (const separator of [' — ', ' – ', ' - ']) {
    if (!title.includes(separator)) continue;
    const [left, ...rest] = title.split(separator);
    const right = rest.join(separator).trim();
    if (left.trim() && right) return { ...next, artist: left.trim(), title: right };
  }
  return next;
}

function formatTime(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function roomIdFromUrl() {
  return new URLSearchParams(window.location.search).get('room_id');
}

export default function RoomPage({ roomId: roomIdProp, isActive = true, onEndSession }) {
  const navigate = useNavigate();
  const roomId = roomIdProp !== undefined ? roomIdProp : roomIdFromUrl();
  const token = getToken();
  const [joined, setJoined] = useState(false);
  const [room, setRoom] = useState(null);
  const [user, setUser] = useState(null);
  const [queue, setQueue] = useState([]);
  const [currentTrack, setCurrentTrack] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [isListening, setIsListening] = useState(true);
  const [playbackRoomId, setPlaybackRoomId] = useState(roomId);
  const [listeners, setListeners] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatText, setChatText] = useState('');
  const [connected, setConnected] = useState(false);
  const wsRef = useRef(null);
  const audioRef = useRef(AudioManager.audio);
  const roomOutputClaimedRef = useRef(false);
  const currentTrackIdRef = useRef(null);
  const previousRoomIdRef = useRef(roomId);
  const playbackRateResetRef = useRef(null);
  const joinConfirmedRef = useRef(false);
  const connectionEstablishedRef = useRef(false);
  const manualLeavingRef = useRef(false);
  const roomClosedRef = useRef(false);
  const roomSocketGenerationRef = useRef(0);
  const isActiveRef = useRef(isActive);
  const onEndSessionRef = useRef(onEndSession);

  useEffect(() => {
    isActiveRef.current = isActive;
    onEndSessionRef.current = onEndSession;
  }, [isActive, onEndSession]);

  const authHeaders = { Authorization: `Bearer ${token}` };

  useEffect(() => {
    if (token || !joined) return;
    roomOutputClaimedRef.current = false;
    AudioManager.clearRoomTrack();
    clearRoomPlayback(roomId);
    setJoined(false);
    setCurrentTrack(null);
    setIsPlaying(false);
    onEndSessionRef.current?.();
  }, [token]);

  useEffect(() => {
    if (previousRoomIdRef.current === roomId) return;
    previousRoomIdRef.current = roomId;
    setPlaybackRoomId(roomId);
    currentTrackIdRef.current = null;
    setRoom(null);
    setQueue([]);
    setCurrentTrack(null);
    setIsPlaying(false);
    setPosition(0);
    setIsListening(true);
    roomOutputClaimedRef.current = true;
    AudioManager.clearRoomTrack();
  }, [roomId]);

  useEffect(() => {
    const onTrackChange = () => {
      if (AudioManager.playbackSource === 'room' || !roomOutputClaimedRef.current) return;
      roomOutputClaimedRef.current = false;
      setIsListening(false);
    };

    AudioManager.on('trackchange', onTrackChange);
    return () => AudioManager.off('trackchange', onTrackChange);
  }, []);

  async function loadRoom() {
    const response = await fetch(`/rooms/${roomId}`);
    if (!response.ok) throw new Error('Комната не найдена');
    const data = await response.json();
    setRoom(data);
    document.title = `${data.name || 'Комната'} - Omni Player`;
  }

  async function loadListeners() {
    const response = await fetch(`/rooms/${roomId}/users`);
    if (!response.ok) return;
    const data = await response.json();
    setListeners(Array.isArray(data) ? data : data.users || []);
  }

  function applySnapshot(snapshot) {
    const data = snapshot?.data || snapshot || {};
    if (Array.isArray(data.queue)) setQueue(data.queue.map(normalizeTrack));
    // `room_state` uses current_track while server playback broadcasts use track.
    // Accept both so every client switches its audio source on server-side advance.
    const nextTrack = data.current_track !== undefined ? data.current_track : data.track;
    if (nextTrack !== undefined) {
      setCurrentTrack(nextTrack ? normalizeTrack(nextTrack) : null);
      if (nextTrack && Number(nextTrack.id) !== currentTrackIdRef.current) setPosition(0);
    }
    if (typeof data.is_playing === 'boolean') setIsPlaying(data.is_playing);
    else if (data.playback_state) setIsPlaying(data.playback_state === 'playing');
    if (data.position !== undefined) setPosition(Number(data.position) || 0);
  }

  useEffect(() => {
    if (!joined || !roomId || !token) return undefined;
    let cancelled = false;
    let shouldLeaveOnCleanup = true;
    let websocket = null;
    const generation = ++roomSocketGenerationRef.current;
    manualLeavingRef.current = false;
    roomClosedRef.current = false;
    connectionEstablishedRef.current = false;

    (async () => {
      try {
        if (!joinConfirmedRef.current) {
          const joinResponse = await fetch(`/rooms/${roomId}/join`, { method: 'POST', headers: authHeaders });
          if (!joinResponse.ok) {
            shouldLeaveOnCleanup = false;
            const error = await joinResponse.json().catch(() => ({}));
            const detail = String(error.detail || '');
            if (joinResponse.status === 404) notifyTrackAction('roomNotFound');
            else if (joinResponse.status === 409 || /full|capacity/i.test(detail)) notifyTrackAction('roomFull');
            else if (joinResponse.status === 403) notifyTrackAction('roomForbidden');
            else if (joinResponse.status >= 500) notifyTrackAction('playbackOffline');
            else showToast(detail || 'Не удалось войти в комнату', 'error');
            if (!cancelled) setJoined(false);
            return;
          }
          const joinResult = await joinResponse.json().catch(() => ({}));
          if (joinResult.already_joined) notifyTrackAction('roomAlreadyJoined');
        }
        joinConfirmedRef.current = false;
        const [roomResponse, userResponse] = await Promise.all([
          fetch(`/rooms/${roomId}`),
          fetch('/auth/me', { headers: authHeaders }),
        ]);
        if (cancelled) return;
        if (!roomResponse.ok) {
          if (roomResponse.status === 404) notifyTrackAction('roomNotFound');
          else notifyTrackAction('playbackOffline');
          setJoined(false);
          return;
        }
        const roomData = await roomResponse.json();
        setRoom(roomData);
        document.title = `${roomData.name || 'Комната'} - Omni Player`;
        let currentUserId = null;
        if (userResponse.ok) {
          const currentUser = await userResponse.json();
          currentUserId = currentUser.id;
          setUser(currentUser);
        }
        await loadListeners();
        if (cancelled) return;

        websocket = createRoomWebSocket({
          roomId,
          token,
          onOpen: () => {
            if (generation !== roomSocketGenerationRef.current) return;
            if (connectionEstablishedRef.current) notifyTrackAction('roomReconnected');
            connectionEstablishedRef.current = true;
            setConnected(true);
          },
          onClose: () => {
            if (generation !== roomSocketGenerationRef.current) return;
            setConnected(false);
            if (connectionEstablishedRef.current && !manualLeavingRef.current && !roomClosedRef.current) {
              notifyTrackAction('roomDisconnected');
            }
          },
          onMessage: (data, message) => {
            if (generation !== roomSocketGenerationRef.current) return;
            if (message.type === 'room_closed') {
              roomClosedRef.current = true;
              notifyTrackAction('roomClosed');
              roomOutputClaimedRef.current = false;
              AudioManager.clearRoomTrack();
              clearRoomPlayback(roomId);
              setJoined(false);
              onEndSessionRef.current?.();
              if (isActiveRef.current) navigate('/', { replace: true });
              wsRef.current?.close('room-closed');
              return;
            }

            if (message.type === 'error') {
              const reason = String(data.reason || data.message || '').toLowerCase();
              if (reason.includes('track') && reason.includes('not found')) notifyTrackAction('playbackNotFound');
              else if (reason.includes('not found')) notifyTrackAction('roomNotFound');
              else if (reason.includes('full')) notifyTrackAction('roomFull');
              else if (reason.includes('already')) notifyTrackAction('roomAlreadyJoined');
              else if (reason.includes('permission') || reason.includes('authoriz')) notifyTrackAction('roomForbidden');
              else showToast(data.message || data.reason || 'Команда не выполнена', 'error');
            }
            if (message.type === 'command_result' && data.command === 'playback_control' && data.ok) {
              if (data.action === 'pause') notifyTrackAction('playbackPaused');
              if (data.action === 'play' || data.action === 'next') notifyTrackAction('playbackStarted');
            }

            if (
              (message.type === 'track_change' || message.type === 'track_changed')
              && data.changed_by_user_id != null
              && currentUserId != null
              && Number(data.changed_by_user_id) !== Number(currentUserId)
            ) {
              notifyTrackAction('roomTrackChanged');
            }

            if (message.type === 'room_state' || message.type === 'track_change' || message.type === 'track_changed') {
              applySnapshot(data);
            }
            if (message.type === 'track_sync') {
              const trackId = Number(data.track_id);
              const serverTime = Date.parse(data.server_time || '');
              const networkElapsed = Number.isFinite(serverTime) ? Math.max(0, (Date.now() - serverTime) / 1000) : 0;
              const targetPosition = Number(data.position) + (data.is_playing ? networkElapsed : 0);

              if (!trackId || trackId === currentTrackIdRef.current) {
                setPosition(targetPosition);
                setIsPlaying(Boolean(data.is_playing));
              }
            }
            if (message.type === 'queue_updated' || message.type === 'queue_reordered') {
              if (Array.isArray(data.queue)) setQueue(data.queue.map(normalizeTrack));
              if (Object.prototype.hasOwnProperty.call(data, 'current_track')) {
                applySnapshot({
                  current_track: data.current_track,
                  is_playing: data.playback_session?.playback_state === 'playing',
                  position: data.position || 0,
                });
              }
              if (
                data.updated_by_user_id != null
                && currentUserId != null
                && Number(data.updated_by_user_id) !== Number(currentUserId)
              ) {
                notifyTrackAction('roomQueueUpdated');
              }
            }
            if (message.type === 'playback_stopped') {
              applySnapshot({ current_track: null, is_playing: false, position: 0 });
            }
            if (message.type === 'chat') setChatMessages((previous) => [...previous, data]);
            if (message.type === 'chat_history') setChatMessages(Array.isArray(data) ? data : data.messages || []);
            if (message.type === 'user_count') loadListeners();
          },
        });
        wsRef.current = websocket;
      } catch {
        if (!cancelled) notifyTrackAction('playbackOffline');
      }
    })();

    return () => {
      cancelled = true;
      if (generation === roomSocketGenerationRef.current) roomSocketGenerationRef.current += 1;
      websocket?.close('room-page-unmount');
      if (shouldLeaveOnCleanup && !manualLeavingRef.current && !roomClosedRef.current) {
        fetch(`/rooms/${roomId}/leave`, { method: 'POST', keepalive: true, headers: authHeaders }).catch(() => {});
      }
    };
  }, [joined, roomId, token, navigate]);

  useEffect(() => {
    if (playbackRoomId !== roomId) {
      AudioManager.clearRoomTrack();
      return;
    }
    if (!currentTrack) {
      currentTrackIdRef.current = null;
      AudioManager.clearRoomTrack();
      return;
    }
    if (!isListening || !roomOutputClaimedRef.current) {
      if (AudioManager.clearRoomTrack()) currentTrackIdRef.current = null;
      return;
    }

    const audio = audioRef.current;
    console.log('[AUDIO SYNC]', {
      time: new Date().toISOString(),
      trackId: currentTrack.id,
      previousTrackId: currentTrackIdRef.current,
      position,
      currentTime: audio.currentTime,
      paused: audio.paused,
      readyState: audio.readyState,
      isPlaying,
      src: audio.currentSrc || audio.src,
    });

    const trackId = Number(currentTrack.id);
    if (currentTrackIdRef.current !== trackId || AudioManager.playbackSource !== 'room') {
      console.log('[AUDIO TRACK CHANGE]', {
        previousTrackId: currentTrackIdRef.current,
        nextTrackId: trackId,
        position,
      });

      currentTrackIdRef.current = trackId;
      AudioManager.loadRoomTrack(
        currentTrack,
        `/stream/room/${roomId}/stream?track=${trackId}&t=${Date.now()}`,
      );
      const syncPosition = () => {
        const duration = Number(audio.duration);
        const target = Math.max(0, Math.min(Number(position) || 0, duration > 0 ? duration - 0.25 : Number(position) || 0));

        console.log('[AUDIO METADATA SYNC]', {
          trackId,
          duration,
          target,
          currentTime: audio.currentTime,
        });

        if (Math.abs(audio.currentTime - target) > 0.25) audio.currentTime = target;
      };
      audio.addEventListener('loadedmetadata', syncPosition, { once: true });
      audio.load();
    }
    const duration = Number(audio.duration);
    const targetPosition = Math.max(
      0,
      Math.min(Number(position) || 0, duration > 0 ? duration - 0.25 : Number(position) || 0),
    );
    const drift = targetPosition - audio.currentTime;
    const atTrackEnd = duration > 0 && targetPosition >= duration - 0.25;
    if (audio.readyState >= 1 && Math.abs(drift) > 0.75) {
      console.log('[AUDIO SEEK]', {
        trackId,
        from: audio.currentTime,
        to: targetPosition,
        position,
      });

      audio.currentTime = targetPosition;
    } else if (audio.readyState >= 1 && isPlaying && Math.abs(drift) > 0.08) {
      // Small drift is corrected without an audible seek.
      audio.playbackRate = drift > 0 ? 1.03 : 0.97;
      if (playbackRateResetRef.current) window.clearTimeout(playbackRateResetRef.current);
      playbackRateResetRef.current = window.setTimeout(() => {
        audio.playbackRate = 1;
      }, 2000);
    }
    if (isPlaying && !atTrackEnd && !audio.ended) {
      console.log('[AUDIO PLAY REQUEST]', {
        trackId,
        currentTime: audio.currentTime,
        paused: audio.paused,
      });

      audio.play().catch((error) => {
        console.error('[AUDIO PLAY ERROR]', error);
        if (error?.name === 'NotAllowedError') showToast('Нажмите Play, чтобы разрешить воспроизведение', 'info');
        else if (error?.name !== 'AbortError') {
          notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
        }
      });
    } else {
      console.log('[AUDIO PAUSE REQUEST]', {
        trackId,
        currentTime: audio.currentTime,
      });

      audio.pause();
      audio.playbackRate = 1;
    }
  }, [currentTrack, isListening, isPlaying, position, playbackRoomId, roomId]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return undefined;

    const reportEnded = () => {
      // This is only a fast-path hint. The backend validates its own expected end
      // time before advancing, so a listener cannot force a premature track change.
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send({
          type: 'playback_ended',
          track_id: currentTrackIdRef.current,
        });
      }
    };

    const logAudioEvent = (event) => {
      console.log(`[AUDIO EVENT: ${event.type}]`, {
        time: new Date().toISOString(),
        trackId: currentTrackIdRef.current,
        currentTime: audio.currentTime,
        duration: audio.duration,
        paused: audio.paused,
        ended: audio.ended,
        readyState: audio.readyState,
        networkState: audio.networkState,
        src: audio.currentSrc || audio.src,
      });
    };

    const events = [
      'loadstart',
      'loadedmetadata',
      'canplay',
      'playing',
      'pause',
      'waiting',
      'stalled',
      'seeking',
      'seeked',
      'ended',
      'emptied',
      'error',
    ];
    const handleAudioError = () => {
      notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
    };

    events.forEach((eventName) => {
      audio.addEventListener(eventName, logAudioEvent);
    });
    audio.addEventListener('error', handleAudioError);
    audio.addEventListener('ended', reportEnded);

    return () => {
      events.forEach((eventName) => {
        audio.removeEventListener(eventName, logAudioEvent);
      });
      audio.removeEventListener('error', handleAudioError);
      audio.removeEventListener('ended', reportEnded);
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) return undefined;
    const timer = setInterval(() => {
      const audio = audioRef.current;

      if (!isListening) {
        setPosition((previous) => {
          const next = previous + 1;
          const duration = Number(currentTrack?.duration) || 0;
          return duration > 0 ? Math.min(next, duration) : next;
        });
        return;
      }

      console.log('[AUDIO TIMER]', {
        time: new Date().toISOString(),
        trackId: currentTrackIdRef.current,
        position,
        currentTime: audio?.currentTime ?? null,
        paused: audio?.paused ?? null,
        readyState: audio?.readyState ?? null,
        isPlaying,
      });

      if (audio && !audio.paused) setPosition(audio.currentTime);
    }, 1000);
    return () => clearInterval(timer);
  }, [currentTrack?.duration, isListening, isPlaying]);

  useEffect(() => {
    if (!joined || !roomId || playbackRoomId !== roomId) {
      clearRoomPlayback();
      return;
    }

    const audio = audioRef.current;
    updateRoomPlayback({
      roomId,
      track: currentTrack,
      isPlaying,
      currentTime: position,
      duration: Number(currentTrack?.duration) || Number(audio?.duration) || 0,
      volume: audio?.volume ?? 0.8,
      isListening,
      controls: {
        setListening: (listening) => setRoomListening(listening),
        leave: leaveRoom,
        setVolume: (volume) => {
          if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volume));
        },
      },
    });
  }, [joined, roomId, playbackRoomId, currentTrack, isPlaying, position, isListening]);

  useEffect(() => () => clearRoomPlayback(roomId), [roomId]);

  function send(type, payload = {}) {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      notifyTrackAction('roomDisconnected');
      return false;
    }
    return wsRef.current.send({ type, ...payload });
  }

  async function leaveRoom() {
    manualLeavingRef.current = true;
    roomOutputClaimedRef.current = false;
    AudioManager.clearRoomTrack();
    setIsListening(false);
    try {
      const response = await fetch(`/rooms/${roomId}/leave`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (response.ok) notifyTrackAction('roomLeft');
      else if (response.status === 404) notifyTrackAction('roomNotFound');
      else if (response.status === 403) notifyTrackAction('roomForbidden');
      else notifyTrackAction('roomDisconnected');
    } catch {
      notifyTrackAction('playbackOffline');
    }
    clearRoomPlayback(roomId);
    onEndSessionRef.current?.();
    navigate('/');
  }

  function setRoomListening(listening) {
    roomOutputClaimedRef.current = Boolean(listening);
    setIsListening(Boolean(listening));
  }

  function sendChat() {
    const content = chatText.trim();
    if (content && send('chat', { content })) setChatText('');
  }

  if (!joined) {
    return (
      <>
        {isActive && (
          <RoomLobby
            roomId={roomId}
            onBack={() => {
              onEndSession?.();
              navigate('/');
            }}
            onJoin={(result) => {
              joinConfirmedRef.current = Boolean(result?.alreadyJoined);
              setRoomListening(true);
              setJoined(true);
            }}
          />
        )}
      </>
    );
  }

  return (
    <>
      <div className={`room-page ${isActive ? '' : 'room-page-hidden'}`}>
      <div className="room-topbar glass glass-secondary glass-refract">
        <button className="topbar-back glass-tertiary" onClick={() => navigate('/')}><i className="fa-solid fa-arrow-left" /></button>
        <div className="topbar-title">{room?.name || 'Комната'}</div>
        <div className="topbar-online"><span className="online-dot" />{listeners.length} online</div>
        <Equalizer audioRef={audioRef} isActive={isActive} />
        <button className="topbar-back glass-tertiary" id="themeToggle" title="Переключить тему"><i className="fa-solid fa-moon" id="themeIcon" /></button>
      </div>

      <div className="room-layout">
        <main className="room-left">
          <section className="glass glass-primary player-card">
            <div className={`artwork-container ${isPlaying ? 'spinning' : ''}`}>
              <div className="artwork-img">
                {currentTrack?.thumbnail ? <img src={getImageUrl(currentTrack.thumbnail)} alt="" /> : <div className="artwork-placeholder-icon"><i className="fa-solid fa-music" /></div>}
              </div>
            </div>
            <div className="track-info">
              <div className="track-title">{currentTrack?.title || 'Нет треков в очереди'}</div>
              <div className="track-artist text-secondary">{currentTrack?.artist || '-'}</div>
            </div>
            <div className="progress-section">
              <div className="progress-times"><span>{formatTime(position)}</span><span>{formatTime(currentTrack?.duration)}</span></div>
              <div className="progress-bar-wrap"><div className="progress-bar-fill" style={{ width: `${currentTrack?.duration ? Math.min(100, (position / currentTrack.duration) * 100) : 0}%` }} /></div>
            </div>
            <div className="controls">
              <button
                className="ctrl-btn ctrl-btn-lg"
                disabled={!currentTrack}
                onClick={() => setRoomListening(!isListening)}
                title={isListening ? 'Отключиться от источника звука' : 'Подключиться к источнику звука'}
                aria-label={isListening ? 'Отключиться от источника звука' : 'Подключиться к источнику звука'}
              >
                <i className={`fa-solid fa-${isListening ? 'pause' : 'play'}`} />
              </button>
            </div>
            <div className="volume-row"><i className="fa-solid fa-volume-low" /><input className="volume-slider" type="range" min="0" max="100" defaultValue="80" onChange={(event) => { if (audioRef.current) audioRef.current.volume = Number(event.target.value) / 100; }} /><i className="fa-solid fa-volume-high" /></div>
          </section>

          <section className="glass glass-secondary coverflow-section">
            <div className="coverflow-stage-wrap"><div className="coverflow-stage">
              {[-2, -1, 0, 1, 2].map((offset) => {
                const index = queue.findIndex((track) => track.id === currentTrack?.id) + offset;
                const track = queue[index];
                return <div className={`cf-cover ${track ? '' : 'cf-cover-empty'}`} data-pos={offset} key={offset}><div className="cf-cover-img">{track?.thumbnail ? <img src={getImageUrl(track.thumbnail)} alt="" /> : <i className="fa-solid fa-music" />}</div></div>;
              })}
            </div></div>
            <div className="cf-info"><div className="cf-title">{currentTrack?.title || 'Нет треков в очереди'}</div><div className="cf-artist">{currentTrack?.artist || 'Добавьте треки'}</div></div>
          </section>
        </main>

        <aside className="room-right">
          <section className="glass glass-secondary queue-panel">
            <div className="panel-header">
              <div className="panel-title"><i className="fa-solid fa-list-ul" /> Очередь</div>
              <div className="header-actions">
                <button className="btn btn-icon" title="Открыть управление на странице Live" onClick={() => navigate(`/live?room_id=${roomId}`)}>
                  <i className="fa-solid fa-sliders" />
                </button>
              </div>
            </div>
            <div className="queue-list">
              {!queue.length && <div className="empty-state"><i className="fa-solid fa-music" /><p>Очередь пуста</p></div>}
              {queue.map((track) => (
                <div className={`queue-item ${currentTrack?.id === track.id ? 'active' : ''}`} key={track.id}>
                  <div className="queue-thumb">{track.thumbnail ? <img src={getImageUrl(track.thumbnail)} alt="" /> : <i className="fa-solid fa-music" />}</div>
                  <div className="queue-item-info"><div className="queue-item-title">{track.title || 'Без названия'}</div><div className="queue-item-dur">{formatTime(track.duration)}</div></div>
                </div>
              ))}
            </div>
          </section>

          <section className="glass glass-secondary chat-panel">
            <div className="panel-header"><div className="panel-title"><i className="fa-solid fa-comments" /> Чат комнаты</div></div>
            <div className="chat-messages">{!chatMessages.length && <div className="empty-state"><p>Начните разговор</p></div>}{chatMessages.map((message, index) => <div className="chat-msg" key={`${message.id || index}-${index}`}><div className="chat-avatar">{(message.user || message.username || '?')[0].toUpperCase()}</div><div className="chat-bubble"><div className="chat-meta"><span className="chat-username">{message.user || message.username || 'Аноним'}</span></div><div className="chat-text">{message.content || message.message}</div></div></div>)}</div>
            <div className="chat-input-row"><input className="input" value={chatText} onChange={(event) => setChatText(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && sendChat()} placeholder="Сообщение..." /><button className="btn btn-accent btn-icon" onClick={sendChat}><i className="fa-solid fa-paper-plane" /></button></div>
          </section>

          <section className="glass glass-secondary listeners-panel">
            <div className="panel-header"><div className="panel-title"><i className="fa-solid fa-headphones" /> Слушатели</div><span className="badge">{listeners.length} online</span></div>
            <div className="listeners-list">{!listeners.length && <div className="empty-state"><p>Нет слушателей</p></div>}{listeners.map((listener) => <div className="listener-item" key={listener.id}><div className="listener-avatar">{(listener.username || '?')[0].toUpperCase()}</div><div className="listener-name">{listener.username || 'Аноним'}</div><span className="listener-role role-user">User</span></div>)}</div>
          </section>
          <section className="glass glass-secondary room-info-bar"><div className="info-pill glass-tertiary"><i className="fa-solid fa-crown" /> <span>{room?.creator_username || room?.creator_id || 'Host'}</span></div><div className="info-pill glass-tertiary"><i className="fa-solid fa-globe" /> <span>{room?.room_type === 'private' ? 'Приватная' : 'Публичная'}</span></div><div className="info-pill glass-tertiary"><i className="fa-solid fa-headphones" /> <span>{listeners.length}</span></div></section>
        </aside>
      </div>
      </div>
    </>
  );
}