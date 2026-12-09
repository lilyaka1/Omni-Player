import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import { authFetch, getToken } from '../utils/auth';
import AudioManager from '../utils/AudioManager';
import QueueStore from '../utils/QueueStore';
import { formatTime } from '../utils/format';
import { getImageUrl } from '../utils/image';
import { showToast } from '../utils/toast';
import { notifyTrackAction } from '../utils/trackActions';

export default function PlaylistPage() {
  const { playlistId } = useParams();
  const navigate = useNavigate();
  const [playlist, setPlaylist] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [libraryTracks, setLibraryTracks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [error, setError] = useState('');
  const [isOwner, setIsOwner] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', description: '', is_public: false });
  const [librarySearch, setLibrarySearch] = useState('');
  const [busyTrackId, setBusyTrackId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [coverUploading, setCoverUploading] = useState(false);
  const [orderingTracks, setOrderingTracks] = useState(false);
  const coverInputRef = useRef(null);

  const loadPlaylist = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token = getToken();
      let response;
      let ownsPlaylist = false;

      if (token) {
        response = await authFetch(`/api/player/playlists/${playlistId}/tracks`);
        ownsPlaylist = response.ok;
        if (response.status === 403) {
          response = await authFetch(`/api/player/playlists/public/${playlistId}/tracks`);
        }
      } else {
        response = await fetch(`/api/player/playlists/public/${playlistId}/tracks`);
      }

      if (!response.ok) {
        setError(response.status === 404 ? 'Плейлист не найден' : 'Не удалось загрузить плейлист');
        return;
      }

      const data = await response.json();
      const loadedPlaylist = data.playlist;
      setPlaylist(loadedPlaylist);
      setTracks(data.tracks || []);
      setIsOwner(ownsPlaylist);
      setEditForm({
        name: loadedPlaylist.name || '',
        description: loadedPlaylist.description || '',
        is_public: Boolean(loadedPlaylist.is_public),
      });
    } catch {
      setError('Не удалось загрузить плейлист');
    } finally {
      setLoading(false);
    }
  }, [playlistId]);

  useEffect(() => {
    loadPlaylist();
  }, [loadPlaylist]);

  useEffect(() => {
    if (!isOwner) return undefined;
    let cancelled = false;
    setLibraryLoading(true);

    authFetch('/api/player/library')
      .then(async (response) => {
        if (!response.ok) throw new Error(`Failed to load library (${response.status})`);
        const data = await response.json();
        if (!cancelled) setLibraryTracks(data.tracks || []);
      })
      .catch(() => {
        if (!cancelled) showToast('Не удалось загрузить медиатеку', 'error');
      })
      .finally(() => {
        if (!cancelled) setLibraryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOwner]);

  const existingTrackIds = useMemo(
    () => new Set(tracks.map((track) => String(track.id))),
    [tracks],
  );
  const availableTracks = useMemo(() => {
    const query = librarySearch.trim().toLowerCase();
    return libraryTracks.filter((track) => {
      if (existingTrackIds.has(String(track.id))) return false;
      if (!query) return true;
      return `${track.title || ''} ${track.artist || ''}`.toLowerCase().includes(query);
    });
  }, [existingTrackIds, librarySearch, libraryTracks]);

  async function savePlaylist(event) {
    event.preventDefault();
    const name = editForm.name.trim();
    if (!name) {
      showToast('Введите название плейлиста', 'warning');
      return;
    }

    setSaving(true);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description: editForm.description.trim(),
          is_public: editForm.is_public,
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось сохранить плейлист', 'error');
        return;
      }

      const updated = await response.json();
      setPlaylist((current) => ({ ...current, ...updated }));
      setEditing(false);
      notifyTrackAction('playlistSaved');
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setSaving(false);
    }
  }

  async function addTrack(track) {
    setBusyTrackId(track.id);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_id: track.id }),
      });
      if (response.status === 409) {
        notifyTrackAction('playlistDuplicate');
        return;
      }
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось добавить трек', 'error');
        return;
      }

      const updated = await response.json();
      setPlaylist((current) => ({ ...current, ...updated }));
      await loadPlaylist();
      notifyTrackAction('playlistAdded', { name: playlist?.name || '' });
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setBusyTrackId(null);
    }
  }

  async function removeTrack(track) {
    if (!window.confirm(`Удалить «${track.title || 'этот трек'}» из плейлиста?`)) return;
    setBusyTrackId(track.id);
    try {
      const response = await authFetch(
        `/api/player/playlists/${playlistId}/tracks/${track.id}`,
        { method: 'DELETE' },
      );
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось удалить трек', 'error');
        return;
      }
      const updated = await response.json();
      setPlaylist((current) => ({ ...current, ...updated }));
      setTracks((current) => current.filter((item) => item.id !== track.id));
      showToast('Трек удалён из плейлиста', 'success');
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setBusyTrackId(null);
    }
  }

  async function moveTrack(trackIndex, offset) {
    const destination = trackIndex + offset;
    if (destination < 0 || destination >= tracks.length || orderingTracks) return;

    const reorderedTracks = [...tracks];
    [reorderedTracks[trackIndex], reorderedTracks[destination]] = [
      reorderedTracks[destination],
      reorderedTracks[trackIndex],
    ];
    setOrderingTracks(true);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}/tracks/order`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_ids: reorderedTracks.map((track) => track.id) }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось изменить порядок треков', 'error');
        return;
      }
      setTracks(reorderedTracks);
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setOrderingTracks(false);
    }
  }

  async function uploadCover(file) {
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (!['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extension)) {
      showToast('Выберите изображение JPG, PNG, WebP или GIF', 'warning');
      if (coverInputRef.current) coverInputRef.current.value = '';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showToast('Размер обложки не должен превышать 5 МБ', 'warning');
      if (coverInputRef.current) coverInputRef.current.value = '';
      return;
    }

    setCoverUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}/cover`, {
        method: 'POST',
        body: formData,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось загрузить обложку', 'error');
        return;
      }
      const result = await response.json();
      setPlaylist((current) => ({ ...current, ...result.playlist }));
      showToast('Обложка обновлена', 'success');
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setCoverUploading(false);
      if (coverInputRef.current) coverInputRef.current.value = '';
    }
  }

  async function removeCover() {
    setCoverUploading(true);
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}/cover`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось удалить обложку', 'error');
        return;
      }
      const result = await response.json();
      setPlaylist((current) => ({ ...current, ...result.playlist }));
      showToast('Обложка удалена', 'success');
    } catch {
      notifyTrackAction('playbackOffline');
    } finally {
      setCoverUploading(false);
    }
  }

  async function deletePlaylist() {
    if (!window.confirm(`Удалить плейлист «${playlist?.name}»?`)) return;
    try {
      const response = await authFetch(`/api/player/playlists/${playlistId}`, { method: 'DELETE' });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        showToast(result.detail || 'Не удалось удалить плейлист', 'error');
        return;
      }
      notifyTrackAction('playlistDeleted');
      navigate('/', { replace: true });
    } catch {
      notifyTrackAction('playbackOffline');
    }
  }

  async function playPlaylist() {
    if (!tracks.length) {
      notifyTrackAction('playbackEmptyPlaylist');
      return;
    }
    const token = getToken();
    if (!token) {
      showToast('Войдите, чтобы слушать плейлист', 'info');
      return;
    }

    const playableTracks = tracks
      .filter((track) => (
        track.processing_status === 'ready'
        && (track.playable || track.in_library)
        && (track.local_file_path || track.source === 'local' || track.stream_url || track.playable)
      ))
      .map((track) => ({
        ...track,
        playUrl: `/api/player/audio/${track.id}?token=${encodeURIComponent(token)}`,
        status: 'ready',
      }));

    if (!playableTracks.length) {
      const hasPending = tracks.some((track) => track.in_library && track.processing_status !== 'ready');
      showToast(
        hasPending ? 'Треки плейлиста ещё обрабатываются' : 'Нет треков, доступных в вашей медиатеке',
        'warning',
      );
      return;
    }

    QueueStore.setQueue(playableTracks);
    QueueStore.setCurrentIndex(0);
    AudioManager.loadTrack(playableTracks[0]);
    try {
      const started = await AudioManager.play();
      showToast(
        started ? 'Воспроизведение началось' : 'Не удалось загрузить трек',
        started ? 'success' : 'error',
      );
    } catch {
      showToast('Не удалось загрузить трек', 'error');
    }
  }

  if (loading) {
    return (
      <div className="app-shell">
        <Sidebar activePage="playlists" />
        <main className="main-content"><div className="empty-state">Загружаем плейлист…</div></main>
      </div>
    );
  }

  if (error || !playlist) {
    return (
      <div className="app-shell">
        <Sidebar activePage="playlists" />
        <main className="main-content">
          <div className="empty-state">
            <i className="fa-solid fa-triangle-exclamation" />
            <p>{error || 'Плейлист не найден'}</p>
            <button className="btn" onClick={() => navigate('/')}>К плейлистам</button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar activePage="playlists" />
      <main className="main-content">
        <div className="page-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ width: 100, height: 100, flex: '0 0 100px', borderRadius: 12, overflow: 'hidden', background: 'rgba(255,255,255,0.05)', display: 'grid', placeItems: 'center' }}>
              {playlist.thumbnail
                ? <img src={getImageUrl(playlist.thumbnail)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                : <i className="fa-solid fa-list-ul" style={{ fontSize: '1.8rem', opacity: 0.6 }} />}
            </div>
            <div>
            <button className="sec-link" onClick={() => navigate('/')}>← Все плейлисты</button>
            <h2 style={{ marginTop: 8 }}>{playlist.name}</h2>
            <p className="sub">
              {playlist.owner_name ? `Автор: ${playlist.owner_name} · ` : ''}
              {playlist.is_public ? 'Публичный' : 'Приватный'} · {tracks.length} треков
            </p>
            </div>
          </div>
          <div className="header-actions">
            <button className="btn btn-accent" onClick={playPlaylist} disabled={!tracks.length}>
              <i className="fa-solid fa-play" /> Слушать
            </button>
            {isOwner && (
              <>
                <button className="btn" onClick={() => setEditing((current) => !current)}>
                  <i className="fa-solid fa-pen" /> {editing ? 'Закрыть' : 'Изменить'}
                </button>
                <button className="btn" onClick={deletePlaylist} title="Удалить плейлист">
                  <i className="fa-solid fa-trash-can" />
                </button>
              </>
            )}
          </div>
        </div>

        {playlist.description && !editing && (
          <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px' }}>{playlist.description}</p>
        )}

        {editing && (
          <form
            className="glass glass-secondary"
            onSubmit={savePlaylist}
            style={{ display: 'grid', gap: 12, padding: 18, borderRadius: 14, marginBottom: 24 }}
          >
            <div>
              <span className="text-sm text-muted">Обложка плейлиста</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
                <div style={{ width: 72, height: 72, flex: '0 0 72px', borderRadius: 10, overflow: 'hidden', background: 'rgba(255,255,255,0.05)', display: 'grid', placeItems: 'center' }}>
                  {playlist.thumbnail
                    ? <img src={getImageUrl(playlist.thumbnail)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <i className="fa-solid fa-image" />}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    className="btn"
                    type="button"
                    disabled={coverUploading}
                    onClick={() => coverInputRef.current?.click()}
                  >
                    {coverUploading ? 'Загружаем…' : 'Загрузить'}
                  </button>
                  {playlist.thumbnail && (
                    <button className="btn" type="button" disabled={coverUploading} onClick={removeCover}>
                      Удалить обложку
                    </button>
                  )}
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={(event) => uploadCover(event.target.files?.[0])}
                    style={{ display: 'none' }}
                  />
                </div>
              </div>
            </div>
            <label>
              <span className="text-sm text-muted">Название</span>
              <input
                className="input"
                value={editForm.name}
                maxLength={120}
                onChange={(event) => setEditForm((current) => ({ ...current, name: event.target.value }))}
                required
              />
            </label>
            <label>
              <span className="text-sm text-muted">Описание</span>
              <textarea
                className="input"
                rows={3}
                maxLength={500}
                value={editForm.description}
                onChange={(event) => setEditForm((current) => ({ ...current, description: event.target.value }))}
                style={{ resize: 'vertical' }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={editForm.is_public}
                onChange={(event) => setEditForm((current) => ({ ...current, is_public: event.target.checked }))}
              />
              Публичный плейлист
            </label>
            <button className="btn btn-accent" type="submit" disabled={saving}>
              {saving ? 'Сохраняем…' : 'Сохранить'}
            </button>
          </form>
        )}

        <section style={{ marginBottom: 28 }}>
          <div className="sec-header">
            <span className="sec-title">Треки · {tracks.length}</span>
          </div>
          {!tracks.length && (
            <div className="empty-state">
              <i className="fa-solid fa-music" />
              <p>Плейлист пока пуст</p>
            </div>
          )}
          {!!tracks.length && (
            <div className="track-list">
              {tracks.map((track, index) => (
                <div className="track-item" key={track.id}>
                  <div className="track-thumb">
                    {track.thumbnail
                      ? <img src={getImageUrl(track.thumbnail)} alt="" loading="lazy" />
                      : <i className="fa-solid fa-music" />}
                  </div>
                  <div className="track-item-body">
                    <div className="track-item-title">{track.title || 'Без названия'}</div>
                    <div className="track-item-meta">
                      {track.artist || '—'}{track.duration ? ` · ${formatTime(track.duration)}` : ''}
                      {!track.in_library && <span> · нет в вашей медиатеке</span>}
                    </div>
                  </div>
                  {isOwner && (
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={orderingTracks || index === 0}
                        onClick={() => moveTrack(index, -1)}
                        title="Переместить выше"
                        aria-label={`Переместить ${track.title || 'трек'} выше`}
                      >
                        <i className="fa-solid fa-arrow-up" />
                      </button>
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={orderingTracks || index === tracks.length - 1}
                        onClick={() => moveTrack(index, 1)}
                        title="Переместить ниже"
                        aria-label={`Переместить ${track.title || 'трек'} ниже`}
                      >
                        <i className="fa-solid fa-arrow-down" />
                      </button>
                    </div>
                  )}
                  {isOwner && (
                    <button
                      className="btn btn-sm"
                      type="button"
                      disabled={busyTrackId === track.id}
                      onClick={() => removeTrack(track)}
                      title="Удалить трек из плейлиста"
                    >
                      <i className="fa-solid fa-trash-can" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {isOwner && (
          <section className="glass glass-secondary playlist-library-search">
            <div className="sec-header">
              <span className="sec-title"><i className="fa-solid fa-magnifying-glass" /> Найти трек в медиатеке</span>
            </div>
            <form className="playlist-library-search-form" onSubmit={(event) => event.preventDefault()}>
              <i className="fa-solid fa-magnifying-glass" />
              <input
                className="input"
                type="search"
                value={librarySearch}
                onChange={(event) => setLibrarySearch(event.target.value)}
                placeholder="Название или исполнитель"
                aria-label="Поиск трека в медиатеке"
              />
              {librarySearch && <button className="playlist-library-search-clear" type="button" onClick={() => setLibrarySearch('')} aria-label="Очистить поиск"><i className="fa-solid fa-xmark" /></button>}
            </form>
            {libraryLoading && <div className="text-sm text-muted">Загружаем медиатеку…</div>}
            {!libraryLoading && !libraryTracks.length && (
              <div className="empty-state">
                <i className="fa-solid fa-music" />
                <p>Сначала добавьте треки в медиатеку</p>
                <button className="btn" onClick={() => navigate('/player')}>Открыть медиатеку</button>
              </div>
            )}
            {!libraryLoading && !!libraryTracks.length && !librarySearch.trim() && (
              <p className="playlist-search-hint">Введите название трека или исполнителя, чтобы найти музыку.</p>
            )}
            {!libraryLoading && !!librarySearch.trim() && !availableTracks.length && (
              <div className="empty-state playlist-search-empty"><i className="fa-solid fa-magnifying-glass" /><p>В медиатеке ничего не найдено</p></div>
            )}
            {!libraryLoading && !!librarySearch.trim() && !!availableTracks.length && (
              <div className="track-list">
                {availableTracks.map((track) => (
                  <div className="track-item" key={track.id}>
                    <div className="track-thumb">
                      {(track.thumbnail || track.thumbnail_url)
                        ? <img src={getImageUrl(track.thumbnail || track.thumbnail_url)} alt="" loading="lazy" />
                        : <i className="fa-solid fa-music" />}
                    </div>
                    <div className="track-item-body">
                      <div className="track-item-title">{track.title || 'Без названия'}</div>
                      <div className="track-item-meta">
                        {track.artist || '—'}{track.duration ? ` · ${formatTime(track.duration)}` : ''}
                      </div>
                    </div>
                    <button
                      className="btn btn-sm"
                      type="button"
                      disabled={busyTrackId === track.id}
                      onClick={() => addTrack(track)}
                      title="Добавить в плейлист"
                    >
                      <i className="fa-solid fa-plus" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
