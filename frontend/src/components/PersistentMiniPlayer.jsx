import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { getImageUrl } from '../utils/image';
import AudioManager from '../utils/AudioManager';
import QueueStore from '../utils/QueueStore';
import TrackStatus from './TrackStatus';
import {
  createMediaSessionActionHandlers,
  registerMediaSessionActions,
} from '../utils/mediaSession';
import {
  getRoomPlaybackState,
  subscribeToRoomPlayback,
} from '../utils/roomPlaybackStore';
import { notifyTrackAction } from '../utils/trackActions';

function formatTime(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function currentLibraryTrack() {
  return AudioManager.playbackSource === 'library'
    ? AudioManager.currentTrack
    : QueueStore.getCurrentTrack();
}

export default function PersistentMiniPlayer() {
  const location = useLocation();
  const navigate = useNavigate();
  const [libraryTrack, setLibraryTrack] = useState(currentLibraryTrack);
  const [libraryIsPlaying, setLibraryIsPlaying] = useState(
    AudioManager.playbackSource === 'library' && AudioManager.isPlaying,
  );
  const [libraryCurrentTime, setLibraryCurrentTime] = useState(
    AudioManager.playbackSource === 'library' ? AudioManager.getCurrentTime() : 0,
  );
  const [libraryDuration, setLibraryDuration] = useState(
    AudioManager.playbackSource === 'library' ? AudioManager.getDuration() : 0,
  );
  const [volume, setVolume] = useState(AudioManager.getVolume());
  const [shuffle, setShuffle] = useState(QueueStore.isShuffle());
  const [repeatMode, setRepeatMode] = useState(QueueStore.getRepeatMode());
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ right: 16, bottom: 100 });
  const menuButtonRef = useRef(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueTracks, setQueueTracks] = useState(QueueStore.getQueue());
  const [roomState, setRoomState] = useState(getRoomPlaybackState);
  const [activeSource, setActiveSource] = useState(() => (
    getRoomPlaybackState().track && getRoomPlaybackState().isPlaying ? 'room' : 'library'
  ));
  const selectedRef = useRef(null);
  const lastRoomActivation = useRef(roomState.activation);

  useEffect(() => {
    const onTrackChange = () => setLibraryTrack(currentLibraryTrack());
    const onTimeUpdate = ({ currentTime, duration }) => {
      if (AudioManager.playbackSource !== 'library') return;
      setLibraryCurrentTime(currentTime || 0);
      setLibraryDuration(duration || 0);
    };
    const onLoadedMetadata = ({ duration }) => {
      if (AudioManager.playbackSource === 'library') setLibraryDuration(duration || 0);
    };
    const onVolumeChange = ({ volume: nextVolume }) => setVolume(nextVolume);
    const onPlay = () => {
      if (AudioManager.playbackSource !== 'library') return;
      setLibraryIsPlaying(true);
      setActiveSource('library');
    };
    const onPause = () => {
      if (AudioManager.playbackSource === 'library') setLibraryIsPlaying(false);
    };
    const onQueueChange = () => { setLibraryTrack(currentLibraryTrack()); setQueueTracks(QueueStore.getQueue()); };
    const onIndexChange = () => { setLibraryTrack(currentLibraryTrack()); setQueueTracks(QueueStore.getQueue()); };
    const onShuffleChange = ({ shuffle: enabled }) => setShuffle(enabled);
    const onRepeatChange = ({ repeatMode: mode }) => setRepeatMode(mode);

    AudioManager.on('trackchange', onTrackChange);
    AudioManager.on('timeupdate', onTimeUpdate);
    AudioManager.on('loadedmetadata', onLoadedMetadata);
    AudioManager.on('volumechange', onVolumeChange);
    AudioManager.on('play', onPlay);
    AudioManager.on('pause', onPause);
    QueueStore.on('queuechange', onQueueChange);
    QueueStore.on('indexchange', onIndexChange);
    QueueStore.on('shufflechange', onShuffleChange);
    QueueStore.on('repeatchange', onRepeatChange);

    return () => {
      AudioManager.off('trackchange', onTrackChange);
      AudioManager.off('timeupdate', onTimeUpdate);
      AudioManager.off('loadedmetadata', onLoadedMetadata);
      AudioManager.off('volumechange', onVolumeChange);
      AudioManager.off('play', onPlay);
      AudioManager.off('pause', onPause);
      QueueStore.off('queuechange', onQueueChange);
      QueueStore.off('indexchange', onIndexChange);
      QueueStore.off('shufflechange', onShuffleChange);
      QueueStore.off('repeatchange', onRepeatChange);
    };
  }, []);

  useEffect(() => {
    const updateRoomState = () => setRoomState(getRoomPlaybackState());
    const unsubscribe = subscribeToRoomPlayback(updateRoomState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (roomState.activation !== lastRoomActivation.current) {
      lastRoomActivation.current = roomState.activation;
      setActiveSource('room');
    }
  }, [roomState.activation]);

  useEffect(() => {
    if ((location.pathname === '/user' || location.pathname === '/room') && roomState.track) {
      setActiveSource('room');
    }
  }, [location.pathname, roomState.roomId]);

  const playLibraryTrack = useCallback(async (direction) => {
    const queue = QueueStore.getQueue();
    const track = direction > 0 ? QueueStore.next() : QueueStore.previous();
    if (!track) {
      notifyTrackAction(queue.length ? 'playbackUnavailable' : 'queueEmpty');
      return;
    }
    if (track?.status && track.status !== 'ready') {
      notifyTrackAction(['pending', 'processing', 'downloading', 'queued', 'waiting_download'].includes(track.status)
        ? 'playbackLoading'
        : 'playbackUnavailable');
      return;
    }
    if (!track.playUrl) {
      notifyTrackAction('playbackUnavailable');
      return;
    }
    if (
      AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === track.id
      && AudioManager.isPlaying
    ) {
      notifyTrackAction('queueNextAlready');
      return;
    }
    AudioManager.loadTrack(track);
    const started = await AudioManager.play();
    if (started) notifyTrackAction('playbackStarted');
    else notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
  }, []);

  const selected = activeSource === 'room' && roomState.track
    ? {
      source: 'room',
      track: roomState.track,
      isPlaying: roomState.isPlaying,
      currentTime: roomState.currentTime,
      duration: roomState.duration || Number(roomState.track.duration) || 0,
      isListening: roomState.isListening !== false,
      controls: roomState.controls,
    }
    : libraryTrack
      ? {
        source: 'library',
        track: libraryTrack,
        isPlaying: libraryIsPlaying,
        currentTime: libraryCurrentTime,
        duration: libraryDuration || Number(libraryTrack.duration) || 0,
        controls: null,
      }
      : roomState.track
        ? {
          source: 'room',
          track: roomState.track,
          isPlaying: roomState.isPlaying,
          currentTime: roomState.currentTime,
          duration: roomState.duration || Number(roomState.track.duration) || 0,
          isListening: roomState.isListening !== false,
          controls: roomState.controls,
        }
        : null;

  selectedRef.current = selected;

  const seek = useCallback((time) => {
    const current = selectedRef.current;
    if (!current) return;
    if (current.source === 'library') AudioManager.seek(time);
  }, []);

  const previous = useCallback(() => {
    const current = selectedRef.current;
    if (current?.source === 'library') playLibraryTrack(-1);
  }, [playLibraryTrack]);

  const next = useCallback(() => {
    const current = selectedRef.current;
    if (current?.source === 'library') playLibraryTrack(1);
  }, [playLibraryTrack]);

  const play = useCallback(async () => {
    const current = selectedRef.current;
    if (current?.source === 'room') {
      current.controls?.setListening?.(true);
      return;
    }
    const alreadyLoaded = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === current?.track?.id
      && AudioManager.currentTrack?.playUrl === current?.track?.playUrl;
    if (!alreadyLoaded) AudioManager.loadTrack(current?.track);
    const wasResuming = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === current?.track?.id
      && AudioManager.getCurrentTime() > 0;
    const started = await AudioManager.play();
    if (started) notifyTrackAction(wasResuming ? 'playbackResumed' : 'playbackStarted');
    else notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
  }, []);

  const pause = useCallback(() => {
    const current = selectedRef.current;
    if (current?.source === 'room') {
      current.controls?.setListening?.(false);
      return;
    }
    if (AudioManager.playbackSource !== 'library') return;
    AudioManager.pause();
    notifyTrackAction('playbackPaused');
  }, []);

  const togglePlay = useCallback(() => {
    const current = selectedRef.current;
    if (current?.source === 'room') {
      if (current.isListening) pause();
      else play();
    } else if (current?.isPlaying) pause();
    else play();
  }, [pause, play]);

  const toggleShuffle = () => QueueStore.setShuffle(!shuffle);
  const toggleRepeat = () => {
    const modes = ['off', 'one', 'all'];
    QueueStore.setRepeatMode(modes[(modes.indexOf(repeatMode) + 1) % modes.length]);
  };
  const handleVolumeChange = (event) => {
    AudioManager.setVolume(Number(event.target.value));
  };
  const toggleMenu = () => {
    if (!menuOpen && menuButtonRef.current) {
      const rect = menuButtonRef.current.getBoundingClientRect();
      setMenuPosition({ right: Math.max(12, window.innerWidth - rect.right), bottom: Math.max(90, window.innerHeight - rect.top + 10) });
    }
    setMenuOpen((open) => !open);
  };
  const playQueueTrack = (track, index) => {
    if (track?.status && track.status !== 'ready') {
      notifyTrackAction('playbackLoading');
      return;
    }
    if (!track?.playUrl) {
      notifyTrackAction('playbackUnavailable');
      return;
    }
    QueueStore.setCurrentIndex(index);
    AudioManager.loadTrack(track);
    AudioManager.play().then((started) => {
      if (!started) notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
    });
    setActiveSource('library');
  };

  useEffect(() => {
    if (!('mediaSession' in navigator)) return undefined;
    const mediaSession = navigator.mediaSession;
    const handlers = createMediaSessionActionHandlers({
      play,
      pause,
      previous,
      next,
      seek,
      getCurrentTime: () => selectedRef.current?.currentTime || 0,
    });
    return registerMediaSessionActions(mediaSession, handlers);
  }, [next, pause, play, previous, seek]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const mediaSession = navigator.mediaSession;
    if (!selected?.track) {
      mediaSession.metadata = null;
      mediaSession.playbackState = 'none';
      return;
    }

    if (typeof MediaMetadata === 'function') {
      mediaSession.metadata = new MediaMetadata({
        title: selected.track.title || 'Без названия',
        artist: selected.track.artist || 'Неизвестный исполнитель',
        album: selected.track.album || '',
        artwork: selected.track.thumbnail
          ? [{ src: getImageUrl(selected.track.thumbnail), sizes: '512x512', type: 'image/jpeg' }]
          : [],
      });
    }
    mediaSession.playbackState = selected.isPlaying
      && (selected.source !== 'room' || selected.isListening)
      ? 'playing'
      : 'paused';
  }, [selected?.track, selected?.isPlaying]);

  useEffect(() => {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const duration = Number(selected?.duration);
    if (!Number.isFinite(duration) || duration <= 0) return;

    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: selected?.source === 'library' ? AudioManager.getPlaybackRate() : 1,
        position: Math.min(duration, Math.max(0, Number(selected?.currentTime) || 0)),
      });
    } catch (error) {
      if (error?.name !== 'InvalidStateError') {
        console.warn('Unable to update Media Session playback position', error);
      }
    }
  }, [selected?.currentTime, selected?.duration, selected?.source]);

  const roomRoute = location.pathname === '/user' || location.pathname === '/room';
  const hideOnActivePlayer = selected?.source === 'room' && roomRoute;
  const visible = Boolean(selected?.track) && !hideOnActivePlayer;

  useEffect(() => {
    document.body.classList.toggle('has-persistent-player', visible);
    return () => {
      document.body.classList.remove('has-persistent-player');
    };
  }, [visible]);

  if (!visible || !selected) return null;

  const onSeekChange = (event) => seek(Number(event.target.value));
  const openPlayer = () => {
    if (selectedRef.current?.source === 'room' && roomState.roomId) {
      navigate(`/user?room_id=${roomState.roomId}`);
    } else {
      navigate('/player');
    }
  };
  const track = selected?.track;
  const isReady = !track?.status || track.status === 'ready';

  return (
    <section
      className={`persistent-mini-player glass glass-primary ${selected?.source === 'room' ? 'room-mini-player' : ''}`}
      aria-label="Мини-плеер"
    >
      <button className="mini-player-track" onClick={openPlayer} title="Открыть плеер">
        <span className="mini-player-cover">
          {track?.thumbnail
            ? <img src={getImageUrl(track.thumbnail)} alt="" />
            : <i className="fa-solid fa-music" />}
        </span>
        <span className="mini-player-info">
          <span className="mini-player-title">{track?.title || 'Выберите трек из медиатеки'}</span>
          <span className="mini-player-artist">
            {selected?.source === 'room' ? `${track?.artist || 'Комната'} · комната` : track?.artist || 'Локальная библиотека'}
          </span>
          {selected?.source === 'library' && track?.id != null && (
            <TrackStatus
              trackId={track.id}
              initialStatus={track.processing_status || track.status}
              initialProgress={track.processing_progress}
              notifyOnReady
              title={track.title}
            />
          )}
        </span>
      </button>

      <div className="mini-player-controls">
        {selected?.source === 'room' ? (
          <button
            className="mini-player-button mini-player-play"
            onClick={togglePlay}
            title={selected?.isListening ? 'Отключиться от прослушивания' : 'Подключиться к прослушиванию'}
            aria-label={selected?.isListening ? 'Отключиться от прослушивания' : 'Подключиться к прослушиванию'}
          >
            <i className={`fa-solid fa-${selected?.isListening ? 'pause' : 'play'}`} />
          </button>
        ) : (
          <>
            <button className="mini-player-button" onClick={previous} disabled={!track} title="Предыдущий трек" aria-label="Предыдущий трек">
              <i className="fa-solid fa-backward-step" />
            </button>
            <button className="mini-player-button mini-player-play" onClick={togglePlay} disabled={!track || !isReady} title={selected?.isPlaying ? 'Пауза' : 'Воспроизвести'} aria-label={selected?.isPlaying ? 'Пауза' : 'Воспроизвести'}>
              <i className={`fa-solid fa-${selected?.isPlaying ? 'pause' : 'play'}`} />
            </button>
            <button className="mini-player-button" onClick={next} disabled={!track} title="Следующий трек" aria-label="Следующий трек">
              <i className="fa-solid fa-forward-step" />
            </button>
          </>
        )}
      </div>

      <div className="mini-player-progress">
        <span>{formatTime(selected?.currentTime)}</span>
        <input
          type="range"
          min="0"
          max={Math.max(selected?.duration || 1, 1)}
          value={Math.min(selected?.currentTime || 0, selected?.duration || 1)}
          onChange={onSeekChange}
          disabled={selected?.source === 'room' || !selected?.duration}
          aria-label="Позиция воспроизведения"
        />
        <span>{formatTime(selected?.duration)}</span>
      </div>
      {selected?.source !== 'room' && (
        <div className="mini-player-extras mini-player-desktop-extras">
          <button
            className={`mini-player-option ${shuffle ? 'active' : ''}`}
            onClick={toggleShuffle}
            title="Случайный порядок"
            aria-label="Случайный порядок"
            aria-pressed={shuffle}
          >
            <i className="fa-solid fa-shuffle" />
          </button>
          <button
            className={`mini-player-option ${repeatMode !== 'off' ? 'active' : ''}`}
            onClick={toggleRepeat}
            title={repeatMode === 'one' ? 'Повтор одного трека' : repeatMode === 'all' ? 'Повтор очереди' : 'Повтор выключен'}
            aria-label={repeatMode === 'one' ? 'Повтор одного трека' : repeatMode === 'all' ? 'Повтор очереди' : 'Повтор выключен'}
            aria-pressed={repeatMode !== 'off'}
          >
            <i className="fa-solid fa-repeat" />
            {repeatMode === 'one' && <span className="mini-player-repeat-one">1</span>}
          </button>
          <label className="mini-player-volume" title="Громкость">
            <i className="fa-solid fa-volume-low" />
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              onChange={handleVolumeChange}
              aria-label="Громкость"
            />
            <i className="fa-solid fa-volume-high" />
          </label>
        </div>
      )}
      <div className="mini-player-menu-wrap">
        <button ref={menuButtonRef} className="mini-player-button mini-player-menu-trigger" aria-label="Дополнительные действия" aria-expanded={menuOpen} onClick={toggleMenu}><i className="fa-solid fa-ellipsis-vertical" /></button>
      </div>
      {menuOpen && createPortal(<div className="mini-player-menu mini-player-menu-portal" style={{ right: menuPosition.right, bottom: menuPosition.bottom }} role="menu">
          {selected?.source === 'library' && <>
            <button role="menuitem" onClick={() => setQueueOpen((open) => !open)}><i className="fa-solid fa-list-ul" /> Очередь <span className="mini-player-menu-count">{queueTracks.length}</span></button>
            {queueOpen && <div className="mini-player-queue">
              {!queueTracks.length && <div className="mini-player-queue-empty">Очередь пуста</div>}
              {queueTracks.map((item, index) => <div className={`mini-player-queue-item ${String(item.id) === String(selected.track?.id) ? 'active' : ''}`} key={`${item.id}-${index}`}>
                <button className="mini-player-queue-track" onClick={() => playQueueTrack(item, index)}><span>{item.title || 'Без названия'}</span><small>{item.artist || 'Неизвестный исполнитель'}</small></button>
                <button className="mini-player-queue-remove" onClick={() => QueueStore.removeTrack(item.id)} aria-label={`Убрать ${item.title || 'трек'} из очереди`}><i className="fa-solid fa-xmark" /></button>
              </div>)}
            </div>}
            <button role="menuitem" onClick={() => { window.dispatchEvent(new CustomEvent('omni:toggle-lyrics')); setMenuOpen(false); }}><i className="fa-solid fa-microphone-lines" /> Текст песни</button>
            <button role="menuitem" onClick={() => { toggleShuffle(); setMenuOpen(false); }}><i className="fa-solid fa-shuffle" /> Случайный порядок {shuffle ? '· Вкл.' : '· Выкл.'}</button>
            <button role="menuitem" onClick={() => { toggleRepeat(); setMenuOpen(false); }}><i className="fa-solid fa-repeat" /> Повтор {repeatMode === 'off' ? 'выкл.' : repeatMode === 'one' ? 'одного трека' : 'очереди'}</button>
            <label className="mini-player-menu-volume mini-player-mobile-volume"><i className="fa-solid fa-volume-high" /><input type="range" min="0" max="1" step="0.01" value={volume} onChange={handleVolumeChange} aria-label="Громкость" /></label>
          </>}
          {selected?.source === 'room' && <><button role="menuitem" onClick={() => { openPlayer(); setMenuOpen(false); }}><i className="fa-solid fa-circle-info" /> Открыть комнату</button><button role="menuitem" onClick={() => { roomState.controls?.leave?.(); setMenuOpen(false); }}><i className="fa-solid fa-right-from-bracket" /> Выйти из комнаты</button></>}
        </div>, document.body)}
    </section>
  );
}
