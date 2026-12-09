import { getImageUrl } from '../utils/image';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { authFetch, getToken } from '../utils/auth';
import { formatTime } from '../utils/format';
import AudioManager from '../utils/AudioManager';
import QueueStore from '../utils/QueueStore';
import { setupKeyboardShortcuts } from '../utils/keyboardShortcuts';
import { showToast } from '../utils/toast';
import { notifyTrackAction } from '../utils/trackActions';

// Импорт компонентов
import Lyrics from '../components/Lyrics';
import EditTrackModal from '../components/EditTrackModal';
import Sidebar from '../components/Sidebar';

// Импорт хуков
import useLibraryData from '../hooks/useLibraryData';
import useSearch from '../hooks/useSearch';

  function normalizeLibraryTrack(item, token) {
  const t = item && item.track ? item.track : item;
  if (!t || typeof t !== 'object') return null;
  // Определяем source: явное поле, из URL, или из наличия stream_url
  const sourceUrl = String(t.source_page_url || t.page_url || '');
  const source = t.source || (sourceUrl.includes('deezer.com') ? 'deezer' : (sourceUrl.includes('soundcloud.com') ? 'soundcloud' : (sourceUrl.includes('youtube.com') || sourceUrl.includes('youtu.be') ? 'youtube' : 'youtube')));
  const playable = Boolean(t.local_file_path || source === 'local' || t.stream_url);
  const sourcePageUrl = t.source_page_url || t.page_url || null;
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album || '',
    genre: t.genre || '',
    year: t.year || null,
    duration: t.duration,
    thumbnail: t.thumbnail || t.thumbnail_url || null,
    source,
    sourcePageUrl,
    availability: t.availability || null,
    canRedownload: Boolean(sourcePageUrl) && !String(sourcePageUrl).startsWith('local-upload://'),
    localFilePath: t.local_file_path || null,
    playable,
    status: t.status || 'ready',
    processing_status: t.processing_status || t.status || 'ready',
    processing_progress: t.processing_progress || null,
    isFavorite: Boolean(t.is_favorite ?? item?.user_data?.is_favorite),
    playUrl: playable ? `/api/player/audio/${t.id}?token=${encodeURIComponent(token || '')}` : null,
  };
}

export default function LibraryPage() {
  const navigate = useNavigate();
  const token = getToken();

  const {
    libraryTracks: rawLibraryTracks,
    loading: libraryLoading,
    loadLibrary,
    uploadFiles: uploadFilesHook,
    addByUrl: addByUrlHook,
    removeTrack,
    updateTrackMetadata,
    uploadCover,
    redownloadTrack: redownloadTrackHook,
    redownloadingId,
  } = useLibraryData();

  const {
    searchQuery,
    setSearchQuery,
    searchResults,
    officialResults,
    unofficialResults,
    searchErrors,
    searchLoading,
    providerLoading,
    doSearch,
  } = useSearch();
  const otherProvidersLoading = Object.values(providerLoading).some(Boolean);

  // Нормализуем треки библиотеки
  const libraryTracks = useMemo(
    () => rawLibraryTracks.map((item) => normalizeLibraryTrack(item, token)).filter(Boolean),
    [rawLibraryTracks, token]
  );

  // Плеер
  const [currentTrack, setCurrentTrack] = useState(
    (AudioManager.playbackSource === 'library' && AudioManager.currentTrack)
      || QueueStore.getCurrentTrack(),
  );
  const [isPlaying, setIsPlaying] = useState(
    AudioManager.playbackSource === 'library' && AudioManager.isPlaying,
  );
  const [currentTime, setCurrentTime] = useState(
    AudioManager.playbackSource === 'library' ? AudioManager.getCurrentTime() : 0,
  );
  const [duration, setDuration] = useState(
    AudioManager.playbackSource === 'library' ? AudioManager.getDuration() : 0,
  );
  const [volume, setVolume] = useState(AudioManager.getVolume());
  const [shuffle, setShuffle] = useState(QueueStore.isShuffle());
  const [repeatMode, setRepeatMode] = useState(QueueStore.getRepeatMode());
  const canManageCurrentLyrics = Boolean(
    currentTrack && libraryTracks.some((track) => track.id === currentTrack.id)
  );

  // Вкладки
  const [queueTracks, setQueueTracks] = useState(QueueStore.getQueue());
  const [showLyrics, setShowLyrics] = useState(false);

  // Модалки
  const [showAddUrlModal, setShowAddUrlModal] = useState(false);
  const [addUrl, setAddUrl] = useState('');
  const [addMode, setAddMode] = useState('url');
  const [selectedUploadFiles, setSelectedUploadFiles] = useState([]);
  const [addMetadata, setAddMetadata] = useState({ title: '', artist: '', album: '' });
  const [addBusy, setAddBusy] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [playlistsExpanded, setPlaylistsExpanded] = useState(() => {
    try { return localStorage.getItem('omni-library-playlists-expanded') !== 'false'; } catch { return true; }
  });
  const [playlists, setPlaylists] = useState([]);
  const [playlistsLoading, setPlaylistsLoading] = useState(true);
  const [playlistsError, setPlaylistsError] = useState(false);
  const [playlistTrack, setPlaylistTrack] = useState(null);
  const [playlistToAdd, setPlaylistToAdd] = useState('');
  const [showCreatePlaylist, setShowCreatePlaylist] = useState(false);
  const [playlistName, setPlaylistName] = useState('');
  const [playlistDescription, setPlaylistDescription] = useState('');
  const [playlistIsPublic, setPlaylistIsPublic] = useState(false);
  const [playlistTrackIds, setPlaylistTrackIds] = useState([]);
  const [playlistTrackSearch, setPlaylistTrackSearch] = useState('');
  const [playlistCoverFile, setPlaylistCoverFile] = useState(null);
  const [playlistCoverPreview, setPlaylistCoverPreview] = useState('');
  const [playlistBusy, setPlaylistBusy] = useState(false);
  const [favoriteOverrides, setFavoriteOverrides] = useState({});
  const playbackIntentRef = useRef(null);
  const [editTrack, setEditTrack] = useState(null);
  const [editForm, setEditForm] = useState({ title: '', artist: '', album: '', genre: '', year: '' });
  const [editSaving, setEditSaving] = useState(false);
  const [coverUploading, setCoverUploading] = useState(false);

  const totalCount = useMemo(() => libraryTracks.length, [libraryTracks]);
  const playlistCandidates = useMemo(() => {
    const query = playlistTrackSearch.trim().toLowerCase();
    return libraryTracks.filter((track) => (
      !query
      || `${track.title || ''} ${track.artist || ''}`.toLowerCase().includes(query)
    ));
  }, [libraryTracks, playlistTrackSearch]);

  useEffect(() => {
    if (token) loadLibrary();
  }, [token, loadLibrary]);

  // Search after typing pauses so the popup can show its loading state without
  // issuing a separate network request for every keystroke.
  useEffect(() => {
    if (!searchExpanded || !searchQuery.trim()) return undefined;
    const timer = window.setTimeout(() => doSearch(), 350);
    return () => window.clearTimeout(timer);
  }, [searchExpanded, searchQuery, doSearch]);

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    setPlaylistsLoading(true);
    setPlaylistsError(false);
    try {
      const response = await authFetch('/api/player/playlists');
      if (!response.ok) throw new Error(`Failed to load playlists (${response.status})`);
      const data = await response.json();
      setPlaylists(Array.isArray(data.items) ? data.items : []);
    } catch {
      setPlaylistsError(true);
      notifyTrackAction('playlistError');
    } finally {
      setPlaylistsLoading(false);
    }
  }, [token]);

  useEffect(() => { loadPlaylists(); }, [loadPlaylists]);

  useEffect(() => {
    if (!playlistCoverFile) {
      setPlaylistCoverPreview('');
      return undefined;
    }
    const previewUrl = URL.createObjectURL(playlistCoverFile);
    setPlaylistCoverPreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [playlistCoverFile]);

  useEffect(() => {
    const toggleLyrics = () => setShowLyrics((visible) => !visible);
    window.addEventListener('omni:toggle-lyrics', toggleLyrics);
    return () => window.removeEventListener('omni:toggle-lyrics', toggleLyrics);
  }, []);

  useEffect(() => {
    if (!showAddUrlModal && !searchExpanded && !playlistTrack && !showCreatePlaylist) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || addBusy || playlistBusy) return;
      if (showAddUrlModal) setShowAddUrlModal(false);
      else if (searchExpanded) setSearchExpanded(false);
      else if (showCreatePlaylist) setShowCreatePlaylist(false);
      else if (playlistTrack) setPlaylistTrack(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAddUrlModal, searchExpanded, playlistTrack, showCreatePlaylist, addBusy, playlistBusy]);

  // AudioManager события
  useEffect(() => {
    const onLoadedMetadata = ({ duration: dur }) => {
      if (AudioManager.playbackSource !== 'library') return;
      setDuration(Number.isFinite(dur) ? dur : 0);
    };
    const onVolumeChange = ({ volume: nextVolume }) => setVolume(nextVolume);
    const onTimeUpdate = ({ currentTime: time }) => {
      if (AudioManager.playbackSource !== 'library') return;
      setCurrentTime(time || 0);
    };
    const onEnded = () => {
      if (AudioManager.playbackSource !== 'library') return;
      if (repeatMode === 'one') {
        AudioManager.seek(0);
        AudioManager.play();
        return;
      }
      playNext();
    };
    const onError = () => {
      if (AudioManager.playbackSource !== 'library') return;
      setIsPlaying(false);
      playbackIntentRef.current = null;
      notifyTrackAction(navigator.onLine ? 'playbackLoadError' : 'playbackOffline');
    };
    const onPlay = () => {
      if (AudioManager.playbackSource !== 'library') return;
      setIsPlaying(true);
      const intent = playbackIntentRef.current;
      if (intent === 'resume') notifyTrackAction('playbackResumed');
      if (intent === 'start') notifyTrackAction('playbackStarted');
      playbackIntentRef.current = null;
    };
    const onPause = () => {
      if (AudioManager.playbackSource !== 'library') return;
      setIsPlaying(false);
      if (playbackIntentRef.current === 'pause') notifyTrackAction('playbackPaused');
      if (playbackIntentRef.current === 'pause') playbackIntentRef.current = null;
    };

    AudioManager.on('loadedmetadata', onLoadedMetadata);
    AudioManager.on('volumechange', onVolumeChange);
    AudioManager.on('timeupdate', onTimeUpdate);
    AudioManager.on('ended', onEnded);
    AudioManager.on('error', onError);
    AudioManager.on('play', onPlay);
    AudioManager.on('pause', onPause);

    return () => {
      AudioManager.off('loadedmetadata', onLoadedMetadata);
      AudioManager.off('volumechange', onVolumeChange);
      AudioManager.off('timeupdate', onTimeUpdate);
      AudioManager.off('ended', onEnded);
      AudioManager.off('error', onError);
      AudioManager.off('play', onPlay);
      AudioManager.off('pause', onPause);
    };
  }, [repeatMode]);

  // QueueStore события
  useEffect(() => {
    const onQueueChange = () => {
      setQueueTracks(QueueStore.getQueue());
      setCurrentTrack(QueueStore.getCurrentTrack());
    };
    const onIndexChange = () => {
      setCurrentTrack(QueueStore.getCurrentTrack());
    };
    const onShuffleChange = ({ shuffle: enabled }) => setShuffle(enabled);
    const onRepeatChange = ({ repeatMode: mode }) => setRepeatMode(mode);

    QueueStore.on('queuechange', onQueueChange);
    QueueStore.on('indexchange', onIndexChange);
    QueueStore.on('shufflechange', onShuffleChange);
    QueueStore.on('repeatchange', onRepeatChange);

    return () => {
      QueueStore.off('queuechange', onQueueChange);
      QueueStore.off('indexchange', onIndexChange);
      QueueStore.off('shufflechange', onShuffleChange);
      QueueStore.off('repeatchange', onRepeatChange);
    };
  }, []);

  const isCurrentTrackReady = currentTrack?.status ? currentTrack.status === 'ready' : true;

  // Загрузка трека в AudioManager
  useEffect(() => {
    if (AudioManager.playbackSource === 'room') return;

    const shouldLoad = currentTrack?.playUrl && isCurrentTrackReady;
    if (shouldLoad) {
      const alreadyLoaded = AudioManager.playbackSource === 'library'
        && AudioManager.currentTrack?.id === currentTrack.id
        && AudioManager.currentTrack?.playUrl === currentTrack.playUrl;
      if (!alreadyLoaded) AudioManager.loadTrack(currentTrack);
      setDuration(AudioManager.getDuration() || Number(currentTrack.duration) || 0);
    } else {
      if (AudioManager.playbackSource === 'library') AudioManager.loadTrack(null);
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
    }
  }, [currentTrack?.id, currentTrack?.playUrl, currentTrack?.status]);

  // Автовоспроизведение
  useEffect(() => {
    if (!currentTrack?.playUrl || !isCurrentTrackReady) return;
    if (isPlaying) {
      const alreadyLoaded = AudioManager.playbackSource === 'library'
        && AudioManager.currentTrack?.id === currentTrack.id
        && AudioManager.currentTrack?.playUrl === currentTrack.playUrl;
      if (!alreadyLoaded) AudioManager.loadTrack(currentTrack);
      AudioManager.play().then((started) => {
        if (!started) setIsPlaying(false);
      });
    } else if (AudioManager.playbackSource === 'library') {
      AudioManager.pause();
    }
  }, [isPlaying, currentTrack?.playUrl, currentTrack?.status]);

  // Preload следующего трека
  useEffect(() => {
    const currentIndex = QueueStore.getCurrentIndex();
    const nextIndex = QueueStore.findNextPlayableIndex(1);
    if (nextIndex < 0 || nextIndex === currentIndex) return;
    const nextTrack = QueueStore.getQueue()[nextIndex];
    if (!nextTrack?.playUrl || (nextTrack.status && nextTrack.status !== 'ready')) return;

    const preloadAudio = document.createElement('audio');
    preloadAudio.preload = 'auto';
    preloadAudio.src = nextTrack.playUrl;
    preloadAudio.style.display = 'none';
    document.body.appendChild(preloadAudio);

    return () => {
      preloadAudio.pause();
      preloadAudio.src = '';
      document.body.removeChild(preloadAudio);
    };
  }, [currentTrack?.id]);

  // Keyboard shortcuts
  useEffect(() => {
    let savedVolume = volume;
    const handlers = {
      togglePlay,
      next: playNext,
      previous: playPrev,
      seekForward: (seconds) => AudioManager.seek(AudioManager.getCurrentTime() + seconds),
      seekBackward: (seconds) => AudioManager.seek(AudioManager.getCurrentTime() - seconds),
      volumeUp: (delta) => {
        const v = Math.min(1, volume + delta);
        setVolume(v);
        AudioManager.setVolume(v);
      },
      volumeDown: (delta) => {
        const v = Math.max(0, volume - delta);
        setVolume(v);
        AudioManager.setVolume(v);
      },
      toggleMute: () => {
        if (volume > 0) {
          savedVolume = volume;
          setVolume(0);
          AudioManager.setVolume(0);
        } else {
          const restore = savedVolume > 0 ? savedVolume : 0.85;
          setVolume(restore);
          AudioManager.setVolume(restore);
        }
      },
      toggleShuffle: () => QueueStore.setShuffle(!shuffle),
      toggleRepeat: () => {
        const modes = ['off', 'one', 'all'];
        const next = modes[(modes.indexOf(repeatMode) + 1) % modes.length];
        QueueStore.setRepeatMode(next);
      },
      seekToPercent: (percent) => AudioManager.seek((duration || 0) * (percent / 100)),
    };
    return setupKeyboardShortcuts(handlers);
  }, [volume, shuffle, repeatMode, duration, togglePlay, playNext, playPrev]);

  // --- Функции управления плеером ---
  function playTrackByIndex(index) {
    const q = QueueStore.getQueue();
    if (!q.length) {
      notifyTrackAction('queueEmpty');
      return;
    }
    if (index < 0 || index >= q.length) return;
    const track = q[index];
    if (track?.status && track.status !== 'ready') {
      notifyTrackAction(['pending', 'processing', 'downloading', 'queued', 'waiting_download'].includes(track.status)
        ? 'playbackLoading'
        : 'playbackUnavailable');
      return;
    }
    if (!track?.playUrl) {
      notifyTrackAction('playbackUnavailable');
      return;
    }
    if (
      AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === track.id
      && AudioManager.isPlaying
    ) {
      notifyTrackAction('playbackAlreadyPlaying');
      return;
    }
    playbackIntentRef.current = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === track.id
      && AudioManager.getCurrentTime() > 0
      ? 'resume'
      : 'start';
    const alreadyLoaded = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === track.id
      && AudioManager.currentTrack?.playUrl === track.playUrl;
    if (!alreadyLoaded) AudioManager.loadTrack(track);
    QueueStore.setCurrentIndex(index);
    setIsPlaying(true);
  }

  function playNext() {
    const q = QueueStore.getQueue();
    if (!q.length) {
      notifyTrackAction('queueEmpty');
      return;
    }
    const nextTrack = QueueStore.next();
    if (nextTrack?.id === currentTrack?.id) {
      notifyTrackAction('queueNextAlready');
      return;
    }
    if (nextTrack) {
      AudioManager.loadTrack(nextTrack);
      playbackIntentRef.current = 'start';
      setIsPlaying(true);
    } else {
      notifyTrackAction('playbackUnavailable');
    }
  }

  function playPrev() {
    const q = QueueStore.getQueue();
    if (!q.length) {
      notifyTrackAction('queueEmpty');
      return;
    }
    const prevTrack = QueueStore.previous();
    if (prevTrack) {
      AudioManager.loadTrack(prevTrack);
      playbackIntentRef.current = 'start';
      setIsPlaying(true);
    } else {
      notifyTrackAction('playbackUnavailable');
    }
  }

  function togglePlay() {
    if (!currentTrack?.playUrl) {
      const q = QueueStore.getQueue();
      const firstPlayable = q.findIndex((track) => track.playUrl);
      if (firstPlayable >= 0) playTrackByIndex(firstPlayable);
      else if (!q.length) notifyTrackAction('queueEmpty');
      else notifyTrackAction('playbackUnavailable');
      return;
    }
    if (isPlaying) {
      playbackIntentRef.current = 'pause';
      AudioManager.pause();
      setIsPlaying(false);
      notifyTrackAction('playbackPaused');
      playbackIntentRef.current = null;
      return;
    }
    const alreadyLoaded = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === currentTrack.id
      && AudioManager.currentTrack?.playUrl === currentTrack.playUrl;
    if (!alreadyLoaded) AudioManager.loadTrack(currentTrack);
    playbackIntentRef.current = AudioManager.playbackSource === 'library'
      && AudioManager.currentTrack?.id === currentTrack.id
      && AudioManager.getCurrentTime() > 0
      ? 'resume'
      : 'start';
    setIsPlaying(true);
  }

  function seekTo(value) {
    const nextTime = Math.max(0, Math.min(Number(value) || 0, duration || 0));
    AudioManager.seek(nextTime);
    setCurrentTime(nextTime);
  }

  // --- Библиотека / Очередь ---
  function handlePlayTrack(track) {
    const index = queueTracks.findIndex((t) => t.id === track.id);
    if (index >= 0) playTrackByIndex(index);
  }

  function handlePlayFromLibrary(track) {
    const currentQueue = QueueStore.getQueue();
    const idx = currentQueue.findIndex((t) => String(t.id) === String(track.id));
    if (idx >= 0) {
      playTrackByIndex(idx);
      return;
    }
    QueueStore.addTrack(track);
    const updatedQueue = QueueStore.getQueue();
    setQueueTracks(updatedQueue);
    const newIdx = updatedQueue.findIndex((item) => String(item.id) === String(track.id));
    if (newIdx < 0) {
      notifyTrackAction('queueDuplicate');
      return;
    }
    playbackIntentRef.current = 'start';
    QueueStore.setCurrentIndex(newIdx);
    setIsPlaying(true);
  }

  function handleAddToQueue(track) {
    const idx = QueueStore.getQueue().findIndex((t) => String(t.id) === String(track.id));
    if (idx >= 0) {
      notifyTrackAction('queueDuplicate');
      return;
    }
    QueueStore.addTrack(track);
    setQueueTracks(QueueStore.getQueue());
    notifyTrackAction('queueAdded');
  }

  function handleRemoveFromQueue(trackId) {
    if (!QueueStore.getQueue().some((track) => track.id === trackId)) return;
    QueueStore.removeTrack(trackId);
    setQueueTracks(QueueStore.getQueue());
    notifyTrackAction('queueRemoved');
  }

  async function handleToggleFavorite(track) {
    const isFavorite = favoriteOverrides[track.id] ?? track.isFavorite;
    try {
      const response = await authFetch(`/api/player/library/${track.id}/favorite`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_favorite: !isFavorite }),
      });
      if (!response.ok) {
        notifyTrackAction('favoriteError');
        return;
      }
      const result = await response.json();
      setFavoriteOverrides((current) => ({ ...current, [track.id]: result.is_favorite }));
      if (result.is_favorite) {
        notifyTrackAction(result.changed ? 'favoriteAdded' : 'favoriteAlreadyAdded');
      } else {
        notifyTrackAction('favoriteRemoved');
      }
    } catch {
      notifyTrackAction('favoriteError');
    }
  }

  function startPlaylistCreation() {
    setPlaylistName('');
    setPlaylistDescription('');
    setPlaylistIsPublic(false);
    setPlaylistTrackIds([]);
    setPlaylistTrackSearch('');
    setPlaylistCoverFile(null);
    setShowCreatePlaylist(true);
  }

  function togglePlaylistTrack(trackId) {
    setPlaylistTrackIds((current) => (
      current.includes(trackId)
        ? current.filter((id) => id !== trackId)
        : [...current, trackId]
    ));
  }

  function handlePlaylistCoverChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (!['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extension)) {
      showToast('Выберите изображение JPG, PNG, WebP или GIF', 'warning');
      event.target.value = '';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showToast('Размер обложки не должен превышать 5 МБ', 'warning');
      event.target.value = '';
      return;
    }
    setPlaylistCoverFile(file);
  }

  async function handleCreatePlaylist() {
    const name = playlistName.trim();
    if (!name) {
      notifyTrackAction('playlistNameEmpty');
      return;
    }
    const openNewPlaylist = !playlistTrack;
    setPlaylistBusy(true);
    try {
      const response = await authFetch('/api/player/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description: playlistDescription.trim(),
          is_public: playlistIsPublic,
          track_ids: playlistTrackIds,
        }),
      });
      if (response.status === 409) {
        notifyTrackAction('playlistNameExists');
        return;
      }
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        showToast(
          error.detail || `Не удалось создать плейлист (HTTP ${response.status})`,
          'error',
        );
        return;
      }
      let playlist = await response.json();
      if (playlistCoverFile) {
        const formData = new FormData();
        formData.append('file', playlistCoverFile);
        try {
          const coverResponse = await authFetch(`/api/player/playlists/${playlist.id}/cover`, {
            method: 'POST',
            body: formData,
          });
          if (coverResponse.ok) {
            const coverResult = await coverResponse.json();
            playlist = { ...playlist, ...coverResult.playlist };
          } else {
            const coverError = await coverResponse.json().catch(() => ({}));
            showToast(
              coverError.detail || 'Плейлист создан, но обложку загрузить не удалось',
              'error',
            );
          }
        } catch {
          showToast('Плейлист создан, но обложку загрузить не удалось', 'error');
        }
      }
      setPlaylists((current) => [playlist, ...current]);
      setPlaylistToAdd(String(playlist.id));
      setPlaylistName('');
      setPlaylistDescription('');
      setPlaylistIsPublic(false);
      setPlaylistTrackIds([]);
      setPlaylistTrackSearch('');
      setPlaylistCoverFile(null);
      setShowCreatePlaylist(false);
      notifyTrackAction('playlistCreated');
      if (openNewPlaylist) navigate(`/playlists/${playlist.id}`);
    } catch (error) {
      if (error?.message === 'Unauthorized') {
        showToast('Войдите в аккаунт, чтобы создать плейлист', 'error');
      } else {
        notifyTrackAction('playbackOffline');
      }
    } finally {
      setPlaylistBusy(false);
    }
  }

  async function handleAddTrackToPlaylist() {
    if (!playlistTrack || !playlistToAdd) {
      notifyTrackAction('playlistNotFound');
      return;
    }
    setPlaylistBusy(true);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistToAdd}/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_id: playlistTrack.id }),
      });
      if (response.status === 409) {
        notifyTrackAction('playlistDuplicate');
        return;
      }
      if (response.status === 403) {
        notifyTrackAction('playlistForbidden');
        return;
      }
      if (response.status === 404) {
        const error = await response.json().catch(() => ({}));
        notifyTrackAction(String(error.detail || '').toLowerCase().includes('playlist')
          ? 'playlistNotFound'
          : 'playbackNotFound');
        return;
      }
      if (!response.ok) {
        notifyTrackAction('playlistError');
        return;
      }
      const updatedPlaylist = await response.json();
      setPlaylists((current) => current.map((item) => (
        item.id === updatedPlaylist.id ? updatedPlaylist : item
      )));
      notifyTrackAction('playlistAdded', { name: updatedPlaylist.name });
      setPlaylistTrack(null);
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setPlaylistBusy(false);
    }
  }

  function handleEditTrack(track) {
    setEditTrack(track);
    setEditForm({
      title: track.title || '',
      artist: track.artist || '',
      album: track.album || '',
      genre: track.genre || '',
      year: track.year ? String(track.year) : '',
    });
  }

  async function handleRedownloadTrack(track) {
    if (!track.canRedownload) {
      showToast('У трека нет источника для повторного скачивания', 'error');
      return;
    }
    try {
      await redownloadTrackHook(track.id);
      await loadLibrary();
    } catch {
      // ошибка в хуке
    }
  }

  async function handleRemoveTrack(track) {
    try {
      await removeTrack(track.id, track);
    } catch {
      // ошибка в хуке
    }
  }

  // --- Поиск ---
  async function handleAddTrackFromSearch(result) {
    const pageUrl = result.permalink_url || result.page_url || result.track_page_url ||
      (String(result.provider || '').toLowerCase() === 'deezer' && result.id
        ? `https://www.deezer.com/track/${result.id}`
        : '');
    console.log('[handleAddTrackFromSearch] result:', result, 'pageUrl:', pageUrl);
    if (!pageUrl) {
      showToast('Не удалось получить URL трека', 'error');
      return;
    }
    try {
      const data = await addByUrlHook(pageUrl);
      console.log('[handleAddTrackFromSearch] addByUrlHook returned:', data);
      await loadLibrary();
      showToast('Трек добавлен в библиотеку', 'success');
    } catch (error) {
      console.error('handleAddTrackFromSearch error:', error);
      showToast(`Ошибка: ${error.message || 'Не удалось добавить трек'}`, 'error');
    }
  }

  async function handleAddSearchToQueue(result) {
    const pageUrl = result.provider === 'deezer'
      ? (result.permalink_url || result.page_url || result.track_page_url ||
        (result.id ? `https://www.deezer.com/track/${result.id}` : ''))
      : (result.provider === 'spotify'
        ? result.permalink_url
        : (result.permalink_url || result.page_url || result.track_page_url || ''));
    console.log('[handleAddSearchToQueue] result:', result, 'pageUrl:', pageUrl);
    if (!pageUrl) {
      showToast('Не удалось получить URL трека', 'error');
      return;
    }
    try {
      const data = await addByUrlHook(pageUrl);
      console.log('[handleAddSearchToQueue] addByUrlHook returned:', data);
      // Fetch the persisted row directly. loadLibrary updates React state
      // asynchronously, so the current render may still hold the old list.
      const refreshedLibrary = await loadLibrary({ force: true });
      const newTrackId = data?.track?.id;
      // The add-by-URL response contains only metadata. Resolve the saved
      // library row after reload so local Deezer assets get their play URL.
      const newTrack = newTrackId == null
        ? null
        : refreshedLibrary.find((item) => String(item?.track?.id ?? item?.id) === String(newTrackId));
      if (newTrack) {
        const normalized = normalizeLibraryTrack(newTrack, token);
        if (!normalized?.playUrl || normalized.status !== 'ready') {
          showToast('Трек добавлен, но аудиофайл пока недоступен', 'error');
          return;
        }
        const alreadyInQueue = QueueStore.getQueue().find((t) => String(t.id) === String(normalized.id));
        if (alreadyInQueue) {
          notifyTrackAction('queueDuplicate');
          return;
        }
        QueueStore.addTrack(normalized);
        setQueueTracks(QueueStore.getQueue());
        notifyTrackAction('queueAdded');
      } else {
        showToast('Трек добавлен в библиотеку', 'success');
      }
    } catch (error) {
      console.error('handleAddSearchToQueue error:', error);
      showToast(`Ошибка: ${error.message || 'Не удалось добавить трек в очередь'}`, 'error');
    }
  }

  function openOriginal(result) {
    const url = result.permalink_url || result.page_url || result.track_page_url;
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    else showToast('У источника нет оригинальной ссылки', 'error');
  }

  function renderSearchResult(track, group) {
    const provider = String(track.provider || track.source || '').toLowerCase();
    const availability = String(track.availability || '').toUpperCase();
    const canImport = provider === 'deezer'
      ? Boolean(track.page_url || track.track_page_url || track.permalink_url || track.id)
      : !['RESTRICTED', 'METADATA_ONLY', 'PREVIEW_ONLY'].includes(availability);
    return (
      <div key={`inline-${group}-${provider}-${track.id}`} className="library-inline-search-item">
        <div className="library-inline-search-cover">
          {track.thumbnail ? <img src={getImageUrl(track.thumbnail)} alt="" /> : <i className="fa-solid fa-music" />}
        </div>
        <div className="library-inline-search-info">
          <strong>{track.title || track.name || 'Без названия'}</strong>
          <span>{track.artist || track.uploader || 'Unknown'} · {track.duration ? formatTime(track.duration) : '—'}</span>
        </div>
        <div className="library-inline-search-actions">
          <button className="search-result-add" onClick={() => handleAddTrackFromSearch(track)} disabled={!canImport}>В библиотеку</button>
          <button className="search-result-add" onClick={() => playSearchResult(track)} disabled={!canImport}>Играть</button>
          <button className="search-result-add" onClick={() => openOriginal(track)}>Оригинал</button>
        </div>
      </div>
    );
  }

  function playSearchResult(result) {
    handleAddSearchToQueue(result);
  }

  // --- Загрузка файлов ---
  async function uploadFiles(event) {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    event.target.value = '';
    try {
      await uploadFilesHook(files);
    } catch {
      // ошибка в хуке
    }
  }

  function chooseUploadFiles(files) {
    const audioFiles = Array.from(files || []).filter((file) => file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(file.name));
    if (!audioFiles.length) return;
    setSelectedUploadFiles(audioFiles);
    if (audioFiles.length === 1) setAddMetadata((current) => ({ ...current, title: audioFiles[0].name.replace(/\.[^/.]+$/, '') }));
  }

  async function submitAddTrack() {
    if (addBusy) return;
    setAddBusy(true);
    try {
      if (addMode === 'url') {
        if (!addUrl.trim()) return;
        const result = await addByUrl(addUrl.trim());
        await loadLibrary({ force: true });
        if (result?.track?.id != null && (addMetadata.title || addMetadata.artist || addMetadata.album)) {
          const currentTrack = rawLibraryTracks.find((item) => String(item?.track?.id ?? item?.id) === String(result.track.id));
          const existing = currentTrack?.track || currentTrack || result.track || {};
          await updateTrackMetadata(result.track.id, {
            title: addMetadata.title.trim() || null,
            artist: addMetadata.artist.trim() || existing.artist || null,
            album: addMetadata.album.trim() || existing.album || null,
          });
          await loadLibrary();
        }
      } else {
        if (!selectedUploadFiles.length) return;
        const result = await uploadFilesHook(selectedUploadFiles);
        if (!result) return;
        await loadLibrary();
        if (selectedUploadFiles.length === 1 && result?.tracks?.[0]?.id != null && (addMetadata.title || addMetadata.artist || addMetadata.album)) {
            const uploaded = result.tracks[0];
            await updateTrackMetadata(result.tracks[0].id, {
              title: addMetadata.title.trim() || null,
            artist: addMetadata.artist.trim() || uploaded.track?.artist || uploaded.artist || null,
            album: addMetadata.album.trim() || uploaded.track?.album || uploaded.album || null,
            });
            await loadLibrary();
        }
      }
      setShowAddUrlModal(false);
      setAddUrl('');
      setSelectedUploadFiles([]);
      setAddMetadata({ title: '', artist: '', album: '' });
    } catch (error) {
      showToast(error?.message || 'Не удалось добавить трек', 'error');
    } finally { setAddBusy(false); }
  }

  function togglePlaylistsExpanded() {
    setPlaylistsExpanded((expanded) => {
      const next = !expanded;
      try { localStorage.setItem('omni-library-playlists-expanded', String(next)); } catch { /* storage unavailable */ }
      return next;
    });
  }

  // --- Модалка добавления по URL ---
  async function addByUrl(url) {
    const result = await addByUrlHook(url);
    await loadLibrary();
    return result;
  }

  // --- EditTrackModal ---
  async function saveEditModal() {
    if (!editTrack || editSaving) return;
    setEditSaving(true);
    try {
      const metadata = {
        title: editForm.title.trim() || null,
        artist: editForm.artist.trim() || null,
        album: editForm.album.trim() || null,
        genre: editForm.genre.trim() || null,
        year: editForm.year ? Number(editForm.year) || null : null,
      };
      await updateTrackMetadata(editTrack.id, metadata);
      await loadLibrary();
      setEditTrack(null);
    } catch {
      // ошибка в хуке
    } finally {
      setEditSaving(false);
    }
  }

  async function uploadCoverForEdited(file) {
    if (!editTrack || !file) return;
    setCoverUploading(true);
    try {
      const coverUrl = await uploadCover(editTrack.id, file);
      await loadLibrary();
      setEditTrack((t) => (t ? { ...t, thumbnail: coverUrl || t.thumbnail } : t));
    } catch {
      // ошибка в хуке
    } finally {
      setCoverUploading(false);
    }
  }

  // --- Рендер ---
  if (!token) {
    return (
      <div className="auth-page-wrap">
        <div className="auth-card glass glass-primary" style={{ maxWidth: 520 }}>
          <div className="auth-head">
            <div className="auth-brand">
              <div className="auth-logo"><i className="fa-solid fa-circle-play" /></div>
              <div>
                <h1>Локальный плеер</h1>
                <p>Нужен вход в аккаунт</p>
              </div>
            </div>
          </div>
          <div className="auth-error" style={{ marginBottom: 16 }}>
            Эта страница доступна только после авторизации.
          </div>
          <p style={{ color: 'var(--text-secondary)', marginBottom: 18 }}>
            Войдите в аккаунт, чтобы загружать файлы и слушать их в локальном плеере.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-accent" onClick={() => navigate('/login')}>
              <i className="fa-solid fa-right-to-bracket" /> Войти
            </button>
            <button className="btn" onClick={() => window.location.reload()}>
              Проверить снова
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="library-layout">
        <Sidebar activePage="player" />

        <main className="library-main">
          <div className="page-header-wrap">
            <div>
              <h2>Медиатека</h2>
              <p className="text-sm text-muted" style={{ marginTop: 2 }}>Слушайте сохранённые треки как в обычном аудиоплеере</p>
            </div>
            <div className="library-header-actions">
              <button className="btn btn-accent" onClick={() => setShowAddUrlModal(true)}><i className="fa-solid fa-plus" /> Добавить трек</button>
              <form className={`library-search-expand ${searchExpanded ? 'expanded' : ''}`} onSubmit={(event) => { event.preventDefault(); if (searchQuery.trim()) doSearch(); }}>
                <button className="library-search-trigger" type={searchExpanded ? 'button' : 'submit'} aria-label="Открыть поиск" title="Поиск" onClick={() => { if (!searchExpanded) setSearchExpanded(true); else if (searchQuery.trim()) doSearch(); }}><i className="fa-solid fa-magnifying-glass" /></button>
                {searchExpanded && <input autoFocus className="library-search-input" type="search" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setSearchExpanded(false); }} placeholder="Что хотите послушать?" aria-label="Поиск музыки" />}
              </form>
            </div>
            {searchExpanded && <section className="library-inline-search-results" aria-live="polite">
              {searchLoading && <div className="search-results-status"><div className="spinner" />Ищем официальные релизы…</div>}
              <h3 className="library-search-group-title">Официальные релизы <span>Deezer</span></h3>
              {!officialResults.length && !searchLoading && <div className="library-inline-search-empty">{searchErrors.deezer ? 'Deezer временно недоступен' : 'Результаты появятся после поиска'}</div>}
              {officialResults.map((track) => renderSearchResult(track, 'official'))}
              <h3 className="library-search-group-title">Неофициальные релизы <span>YouTube · SoundCloud</span></h3>
              {otherProvidersLoading && <div className="search-results-status">Ищем на YouTube и SoundCloud…</div>}
              {!unofficialResults.length && !otherProvidersLoading && <div className="library-inline-search-empty">{searchErrors.youtube || searchErrors.soundcloud ? 'Источники временно недоступны или совпадений нет' : 'Результаты появятся после поиска'}</div>}
              {unofficialResults.map((track) => renderSearchResult(track, 'unofficial'))}
            </section>}
          </div>

          {showLyrics && (
            <Lyrics
              track={currentTrack}
              currentTime={currentTime}
              onSeek={seekTo}
              canManage={canManageCurrentLyrics}
            />
          )}

          <input id="localFileInput" type="file" accept="audio/*" multiple style={{ display: 'none' }} onChange={uploadFiles} />

          {(
            <div className="section-panel glass glass-secondary">
              <div className="section-panel-header">
                <div className="section-panel-title"><i className="fa-solid fa-book" /> Мои треки <span className="badge glass-flat">{totalCount}</span></div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-sm" onClick={() => { QueueStore.clearQueue(); libraryTracks.forEach((t) => QueueStore.addTrack(t)); setQueueTracks(QueueStore.getQueue()); showToast('Все треки добавлены в очередь', 'success'); }}>
                    <i className="fa-solid fa-plus" /> В очередь всё
                  </button>
                </div>
              </div>
              <div className="track-list player-queue-list" id="libraryList">
                {!libraryTracks.length && libraryLoading && (
                  <div className="empty-state"><div className="spinner" /><p>Загружаем медиатеку…</p></div>
                )}
                {!libraryTracks.length && !libraryLoading && (
                  <div className="empty-state"><i className="fa-solid fa-music" /><p>Библиотека пуста</p></div>
                )}
                {libraryTracks.map((track) => (
                  <div className={`track-item player-queue-item ${currentTrack?.id === track.id ? 'active' : ''}`} key={track.id}>
                    <div className="track-thumb">
                      {track.thumbnail ? <img src={getImageUrl(track.thumbnail)} alt="" loading="lazy" /> : <i className="fa-solid fa-music" />}
                    </div>
                    <div className="track-item-body">
                      <div className="track-item-title">{track.title || 'Без названия'}</div>
                      <div className="track-item-meta">
                        {track.artist && (
                          <span className="track-item-artist" title={track.artist}>{track.artist}</span>
                        )}
                        {track.duration ? formatTime(track.duration) : '—'}
                        <span className={`source-badge glass-flat ${track.source === 'youtube' ? 'source-yt' : (track.source === 'local' ? 'source-local' : (track.source === 'deezer' ? 'source-deezer' : 'source-sc'))}`} style={{ marginLeft: 4 }}>
                          {track.source === 'youtube' ? 'YT' : (track.source === 'local' ? 'FILE' : (track.source === 'deezer' ? 'DZ' : 'SC'))}
                        </span>
                        {track.source === 'soundcloud' && track.availability && track.availability !== 'FULL' && (
                          <span className={`badge glass-flat availability-${String(track.availability).toLowerCase()}`} style={{ marginLeft: 8 }} title={
                            track.availability === 'PREVIEW_ONLY' ? 'SoundCloud preview only' : (track.availability === 'RESTRICTED' ? 'Requires SoundCloud Go+' : 'Track unavailable')
                          }>
                            {track.availability === 'PREVIEW_ONLY' ? 'Preview only' : (track.availability === 'RESTRICTED' ? 'Restricted' : 'Unknown')}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="track-actions">
                      {(track.playUrl && (!track.availability || track.availability === 'FULL')) && (
                        <button className="track-act-btn" onClick={() => handlePlayFromLibrary(track)} title="Слушать"><i className="fa-solid fa-play" /></button>
                      )}
                      <button className="track-act-btn" onClick={() => handleAddToQueue(track)} title="Добавить в очередь"><i className="fa-solid fa-plus" /></button>
                      <button
                        className={`track-act-btn${(favoriteOverrides[track.id] ?? track.isFavorite) ? ' favorited' : ''}`}
                        onClick={() => handleToggleFavorite(track)}
                        title={(favoriteOverrides[track.id] ?? track.isFavorite) ? 'Убрать из избранного' : 'В избранное'}
                        aria-pressed={favoriteOverrides[track.id] ?? track.isFavorite}
                      >
                        <i className="fa-solid fa-heart" />
                      </button>
                      <button
                        className="track-act-btn"
                        onClick={() => {
                          setPlaylistTrack(track);
                          if (!playlistToAdd && playlists.length) setPlaylistToAdd(String(playlists[0].id));
                        }}
                        title="Добавить в плейлист"
                      >
                        <i className="fa-solid fa-list-ul" />
                      </button>
                      <button className="track-act-btn" onClick={() => handleEditTrack(track)} title="Редактировать"><i className="fa-solid fa-pen" /></button>
                      {track.canRedownload && (
                        <button className="track-act-btn" onClick={() => handleRedownloadTrack(track)} title="Скачать заново" disabled={redownloadingId === track.id}>
                          <i className={`fa-solid ${redownloadingId === track.id ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-down'}`} />
                        </button>
                      )}
                      <button className="track-act-btn del" onClick={() => handleRemoveTrack(track)} title="Удалить из библиотеки"><i className="fa-solid fa-trash-can" /></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(
            <section className="section-panel glass glass-secondary library-playlists">
              <div className="section-panel-header">
                <button className="library-playlists-toggle" aria-expanded={playlistsExpanded} onClick={togglePlaylistsExpanded}>
                  <i className={`fa-solid fa-chevron-${playlistsExpanded ? 'down' : 'right'}`} />
                  <span className="section-panel-title"><i className="fa-solid fa-list-ul" /> Мои плейлисты</span>
                  <span className="badge glass-flat">{playlists.length}</span>
                </button>
                <button className="btn btn-sm" onClick={startPlaylistCreation}><i className="fa-solid fa-plus" /> Создать</button>
              </div>
              {playlistsExpanded && (playlistsLoading ? <p className="text-sm text-muted"><i className="fa-solid fa-spinner fa-spin" /> Загружаем плейлисты…</p> : playlistsError ? <div className="library-playlist-error"><span>Не удалось загрузить плейлисты</span><button className="btn btn-sm" onClick={loadPlaylists}>Повторить</button></div> : playlists.length ? <div className="library-playlist-list">{playlists.map((playlist) => (
                <button className="library-playlist-card glass glass-secondary" key={playlist.id} onClick={() => navigate(`/playlists/${playlist.id}`)}>
                  <i className="fa-solid fa-music" /><span>{playlist.name}</span><small>{playlist.track_count ?? playlist.tracks?.length ?? 0} треков</small>
                </button>
              ))}</div> : <p className="text-sm text-muted">Плейлистов пока нет — создайте первый.</p>)}
            </section>
          )}


        </main>
      </div>

      <EditTrackModal
        track={editTrack}
        isOpen={!!editTrack}
        onClose={() => !editSaving && !coverUploading && setEditTrack(null)}
        onSave={saveEditModal}
        onUploadCover={uploadCoverForEdited}
        editForm={editForm}
        onFormChange={setEditForm}
        isSaving={editSaving}
        isUploadingCover={coverUploading}
      />

      {showAddUrlModal && (
        <div className="modal-overlay open" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !addBusy) setShowAddUrlModal(false); }}>
          <div className="glass glass-primary modal library-dialog library-add-dialog" role="dialog" aria-modal="true" aria-labelledby="add-track-title">
            <header className="library-dialog-heading"><h3 id="add-track-title">Добавить трек</h3><button className="mini-player-button" onClick={() => setShowAddUrlModal(false)} disabled={addBusy} aria-label="Закрыть"><i className="fa-solid fa-xmark" /></button></header>
            <div className="library-mode-switch" role="tablist" aria-label="Способ добавления">
              <button className={addMode === 'url' ? 'active' : ''} onClick={() => setAddMode('url')} role="tab" aria-selected={addMode === 'url'}>По ссылке</button>
              <button className={addMode === 'file' ? 'active' : ''} onClick={() => setAddMode('file')} role="tab" aria-selected={addMode === 'file'}>Свой файл</button>
            </div>
            {addMode === 'url' ? <input className="input" type="url" value={addUrl} onChange={(e) => setAddUrl(e.target.value)} placeholder="Вставьте ссылку на трек" /> : (
              <div className={`library-dropzone ${draggingFiles ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDraggingFiles(true); }} onDragLeave={() => setDraggingFiles(false)} onDrop={(event) => { event.preventDefault(); setDraggingFiles(false); chooseUploadFiles(event.dataTransfer.files); }}>
                <i className="fa-solid fa-cloud-arrow-up" /><strong>{selectedUploadFiles.length ? selectedUploadFiles.map((file) => file.name).join(', ') : 'Перетащите аудиофайл сюда'}</strong><span>MP3, WAV, OGG, M4A, FLAC, AAC · до 100 МБ</span>
                <label className="btn btn-sm" htmlFor="addTrackFileInput">Выбрать файл</label><input id="addTrackFileInput" type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.aac" multiple hidden onChange={(event) => chooseUploadFiles(event.target.files)} />
              </div>
            )}
            <div className="library-metadata-fields"><span className="text-sm text-muted">Метаданные · можно заполнить перед добавлением</span>
              <input className="input" placeholder="Название" value={addMetadata.title} onChange={(event) => setAddMetadata({ ...addMetadata, title: event.target.value })} />
              <input className="input" placeholder="Исполнитель" value={addMetadata.artist} onChange={(event) => setAddMetadata({ ...addMetadata, artist: event.target.value })} />
              <input className="input" placeholder="Альбом" value={addMetadata.album} onChange={(event) => setAddMetadata({ ...addMetadata, album: event.target.value })} />
            </div>
            <div className="library-dialog-actions"><button className="btn" onClick={() => setShowAddUrlModal(false)} disabled={addBusy}>Отмена</button><button className="btn btn-accent" onClick={submitAddTrack} disabled={addBusy || (addMode === 'url' ? !addUrl.trim() : !selectedUploadFiles.length)}>{addBusy ? 'Добавляем…' : 'Добавить в медиатеку'}</button></div>
          </div>
        </div>
      )}



      {playlistTrack && !showCreatePlaylist && (
        <div
          className="modal-overlay open"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !playlistBusy) setPlaylistTrack(null);
          }}
        >
          <div className="glass glass-primary modal" role="dialog" aria-modal="true" aria-labelledby="add-to-playlist-title">
            <h3 id="add-to-playlist-title" style={{ marginBottom: 8, fontSize: '1rem', fontWeight: 700 }}>Добавить в плейлист</h3>
            <p className="text-sm text-muted" style={{ marginBottom: 16 }}>{playlistTrack.title}</p>
            {!playlists.length ? (
              <>
                <p className="text-sm text-muted" style={{ marginBottom: 16 }}>Сначала создайте плейлист.</p>
                <button className="btn btn-accent w-full" onClick={startPlaylistCreation}>
                  Создать плейлист
                </button>
              </>
            ) : (
              <>
                <select className="input" value={playlistToAdd} onChange={(event) => setPlaylistToAdd(event.target.value)} style={{ marginBottom: 14 }}>
                  {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
                </select>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button className="btn btn-accent w-full" disabled={playlistBusy} onClick={handleAddTrackToPlaylist}>
                    {playlistBusy ? 'Добавляем…' : 'Добавить'}
                  </button>
                  <button className="btn w-full" disabled={playlistBusy} onClick={() => setPlaylistTrack(null)}>Отмена</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showCreatePlaylist && (
        <div
          className="modal-overlay open"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !playlistBusy) setShowCreatePlaylist(false);
          }}
        >
          <div
            className="glass glass-primary modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-playlist-title"
            style={{ maxHeight: '90vh', overflowY: 'auto' }}
          >
            <h3 id="create-playlist-title" style={{ marginBottom: 16, fontSize: '1rem', fontWeight: 700 }}>Новый плейлист</h3>
            <input
              className="input"
              maxLength={120}
              value={playlistName}
              onChange={(event) => setPlaylistName(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !playlistBusy) handleCreatePlaylist(); }}
              placeholder="Название плейлиста"
              style={{ marginBottom: 14 }}
              autoFocus
            />
            <textarea
              className="input"
              rows={3}
              maxLength={500}
              value={playlistDescription}
              onChange={(event) => setPlaylistDescription(event.target.value)}
              placeholder="Описание (необязательно)"
              style={{ resize: 'vertical', marginBottom: 14 }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div style={{ width: 76, height: 76, flex: '0 0 76px', overflow: 'hidden', borderRadius: 10, background: 'rgba(255,255,255,0.06)', display: 'grid', placeItems: 'center' }}>
                {playlistCoverPreview
                  ? <img src={playlistCoverPreview} alt="Предпросмотр обложки" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  : <i className="fa-solid fa-image" style={{ opacity: 0.6 }} />}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <label className="btn" style={{ cursor: 'pointer' }}>
                  <i className="fa-solid fa-upload" /> {playlistCoverFile ? 'Заменить обложку' : 'Выбрать обложку'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={handlePlaylistCoverChange}
                    style={{ display: 'none' }}
                  />
                </label>
                {playlistCoverFile && (
                  <button className="btn" type="button" onClick={() => setPlaylistCoverFile(null)}>
                    Убрать
                  </button>
                )}
              </div>
            </div>
            <div style={{ marginBottom: 16 }}>
              <div className="sec-header">
                <span className="sec-title">Треки · выбрано {playlistTrackIds.length}</span>
              </div>
              <div className="search-bar" style={{ marginBottom: 10 }}>
                <i className="fa-solid fa-magnifying-glass" />
                <input
                  className="input"
                  value={playlistTrackSearch}
                  onChange={(event) => setPlaylistTrackSearch(event.target.value)}
                  placeholder="Найти трек или исполнителя"
                />
              </div>
              {libraryLoading && <div className="text-sm text-muted">Загружаем медиатеку…</div>}
              {!libraryLoading && !libraryTracks.length && (
                <div className="text-sm text-muted">Сначала добавьте треки в медиатеку.</div>
              )}
              {!libraryLoading && !!libraryTracks.length && !playlistCandidates.length && (
                <div className="text-sm text-muted">Подходящих треков не найдено.</div>
              )}
              {!libraryLoading && !!playlistCandidates.length && (
                <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--glass-border)', borderRadius: 10 }}>
                  {playlistCandidates.map((track) => (
                    <label
                      className="track-item"
                      key={track.id}
                      style={{ cursor: playlistBusy ? 'default' : 'pointer', padding: '8px 10px' }}
                    >
                      <input
                        type="checkbox"
                        checked={playlistTrackIds.includes(track.id)}
                        disabled={playlistBusy}
                        onChange={() => togglePlaylistTrack(track.id)}
                      />
                      <div className="track-thumb">
                        {track.thumbnail
                          ? <img src={getImageUrl(track.thumbnail)} alt="" loading="lazy" />
                          : <i className="fa-solid fa-music" />}
                      </div>
                      <div className="track-item-body">
                        <div className="track-item-title">{track.title || 'Без названия'}</div>
                        <div className="track-item-meta">
                          {track.artist || '—'}{track.duration ? ` · ${formatTime(track.duration)}` : ''}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={playlistIsPublic}
                onChange={(event) => setPlaylistIsPublic(event.target.checked)}
              />
              Публичный плейлист — показывать в каталоге
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-accent w-full" disabled={playlistBusy} onClick={handleCreatePlaylist}>
                {playlistBusy ? 'Создаём…' : 'Создать'}
              </button>
              <button className="btn w-full" disabled={playlistBusy} onClick={() => setShowCreatePlaylist(false)}>Отмена</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
