import { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../utils/auth';
import { parseLrc } from '../utils/lrc';
import { showToast } from '../utils/toast';

const MAX_LRC_SIZE = 1024 * 1024;

export default function Lyrics({ track, currentTime = 0, onSeek, canManage = false }) {
  const activeLineRef = useRef(null);
  const fileInputRef = useRef(null);
  const [lyrics, setLyrics] = useState(null);
  const [lyricsSource, setLyricsSource] = useState(null);
  const [instrumental, setInstrumental] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [lyricsMode, setLyricsMode] = useState('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [modalError, setModalError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setIsAddModalOpen(false);
    setSearchResults([]);
    setHasSearched(false);
    setSearching(false);
    setModalError('');
    setLyrics(null);
    setLyricsSource(null);
    setInstrumental(false);
    setError('');

    if (!track?.id || !canManage) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    authFetch(`/api/player/library/${track.id}/lyrics`)
      .then(async (response) => {
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.detail || 'Не удалось загрузить LRC');
        }
        return response.json();
      })
      .then((data) => {
        if (cancelled) return;
        setLyrics(data.lrc ? parseLrc(data.lrc) : null);
        setLyricsSource(data.source || null);
        setInstrumental(Boolean(data.instrumental));
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError.message || 'Не удалось загрузить LRC');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [track?.id, canManage]);

  const lines = useMemo(() => {
    if (!Array.isArray(lyrics?.lines)) return [];
    return lyrics.lines
      .filter((line) => Number.isFinite(line?.time) && typeof line?.text === 'string')
      .sort((a, b) => a.time - b.time);
  }, [lyrics]);

  const activeIndex = useMemo(() => {
    let low = 0;
    let high = lines.length - 1;
    let active = -1;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (lines[middle].time <= currentTime) {
        active = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    return active;
  }, [currentTime, lines]);

  useEffect(() => {
    activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeIndex]);

  useEffect(() => {
    if (!isAddModalOpen) return undefined;
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !uploading && !searching) {
        setIsAddModalOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAddModalOpen, searching, uploading]);

  function openAddModal() {
    setLyricsMode('search');
    setSearchQuery([track?.title, track?.artist].filter(Boolean).join(' '));
    setSearchResults([]);
    setHasSearched(false);
    setModalError('');
    setIsAddModalOpen(true);
  }

  async function handleSearch(event) {
    event.preventDefault();
    setSearchResults([]);
    setHasSearched(false);
    if (!track?.id || !searchQuery.trim()) {
      setModalError('Введите название песни или исполнителя');
      return;
    }

    setModalError('');
    setSearching(true);
    try {
      const response = await authFetch(
        `/api/player/library/${track.id}/lyrics/search?q=${encodeURIComponent(searchQuery.trim())}`
      );
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Не удалось найти LRC');
      }
      const data = await response.json();
      setSearchResults(Array.isArray(data.results) ? data.results : []);
      setHasSearched(true);
    } catch (searchError) {
      setModalError(searchError.message || 'Не удалось найти LRC');
    } finally {
      setSearching(false);
    }
  }

  async function handleSelectSearchResult(result) {
    if (!track?.id || !result?.syncedLyrics || !canManage) return;
    setModalError('');
    setUploading(true);
    try {
      const response = await authFetch(
        `/api/player/library/${track.id}/lyrics/search/select`,
        {
          method: 'POST',
          body: JSON.stringify({
            lrc: result.syncedLyrics,
          }),
        }
      );
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Не удалось сохранить выбранный LRC');
      }
      const data = await response.json();
      setLyrics(parseLrc(data.lrc));
      setLyricsSource(data.source || 'personal');
      setInstrumental(false);
      setError('');
      setIsAddModalOpen(false);
      showToast('Текст песни сохранён для вашей медиатеки', 'success');
    } catch (selectError) {
      setModalError(selectError.message || 'Не удалось сохранить выбранный LRC');
      showToast(selectError.message || 'Не удалось сохранить выбранный LRC', 'error');
    } finally {
      setUploading(false);
    }
  }

  async function handleUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !track?.id || !canManage) return;

    setError('');
    setModalError('');
    setUploading(true);
    try {
      if (!file.name.toLowerCase().endsWith('.lrc')) {
        throw new Error('Выберите файл с расширением .lrc');
      }
      if (file.size > MAX_LRC_SIZE) {
        throw new Error('Размер LRC-файла не должен превышать 1 МБ');
      }

      const parsed = parseLrc(await file.text());
      if (!parsed.lines.length) {
        throw new Error('В файле не найдены строки с временными метками');
      }

      const formData = new FormData();
      formData.append('file', file);
      const response = await authFetch(`/api/player/library/${track.id}/lyrics`, {
        method: 'PUT',
        body: formData,
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Не удалось сохранить LRC');
      }

      setLyrics(parsed);
      setLyricsSource('personal');
      setInstrumental(false);
      setIsAddModalOpen(false);
      showToast('LRC сохранён для вашего трека', 'success');
    } catch (uploadError) {
      setError(uploadError.message || 'Не удалось сохранить LRC');
      setModalError(uploadError.message || 'Не удалось сохранить LRC');
      showToast(uploadError.message || 'Не удалось сохранить LRC', 'error');
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete() {
    if (!track?.id || !canManage) return;
    setError('');
    setUploading(true);
    try {
      const response = await authFetch(`/api/player/library/${track.id}/lyrics`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Не удалось удалить LRC');
      }
      const fallbackResponse = await authFetch(`/api/player/library/${track.id}/lyrics`);
      if (!fallbackResponse.ok) {
        const errorData = await fallbackResponse.json().catch(() => ({}));
        throw new Error(errorData.detail || 'LRC удалён, но общий текст не загрузился');
      }
      const fallback = await fallbackResponse.json();
      setLyrics(fallback.lrc ? parseLrc(fallback.lrc) : null);
      setLyricsSource(fallback.source || null);
      setInstrumental(Boolean(fallback.instrumental));
      showToast(
        fallback.lrc || fallback.instrumental
          ? 'Личный LRC удалён; показан общий текст'
          : 'Личный LRC удалён',
        'success'
      );
    } catch (deleteError) {
      setError(deleteError.message || 'Не удалось удалить LRC');
      showToast(deleteError.message || 'Не удалось удалить LRC', 'error');
    } finally {
      setUploading(false);
    }
  }

  return (
    <section id="lyrics-panel" className="library-lyrics glass glass-secondary" aria-label="Текст песни">
      <div className="library-lyrics-heading">
        <div>
          <div className="section-panel-title"><i className="fa-solid fa-microphone-lines" /> Lyrics</div>
          <p className="library-lyrics-source">
            {track?.title ? `${track.title}${track.artist ? ` — ${track.artist}` : ''}` : 'Синхронизированный текст песни'}
          </p>
        </div>
        <div className="library-lyrics-actions">
          <span className={`library-lyrics-status${lines.length ? ' active' : ''}`}>
            <span />
            {loading
              ? 'ЗАГРУЗКА'
              : lines.length
                ? lyricsSource === 'personal' ? 'ЛИЧНЫЙ LRC' : 'LRCLIB'
                : 'НЕТ LRC'}
          </span>
          {canManage && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".lrc,text/plain"
                hidden
                onChange={handleUpload}
              />
              <button
                className="btn btn-sm"
                type="button"
                disabled={loading || uploading}
                onClick={openAddModal}
              >
                {uploading ? 'Сохранение…' : 'Добавить LRC'}
              </button>
              {lyricsSource === 'personal' && lines.length > 0 && (
                <button
                  className="btn btn-sm"
                  type="button"
                  disabled={uploading}
                  onClick={handleDelete}
                >
                  Удалить
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="library-lyrics-window" aria-live="polite">
        {lines.length ? (
          <div className="library-lyrics-list">
            {lines.map((line, index) => (
              <button
                className={`library-lyric-line${index === activeIndex ? ' active' : ''}${index < activeIndex ? ' sung' : ''}`}
                key={`${line.time}-${index}`}
                ref={index === activeIndex ? activeLineRef : null}
                onClick={() => onSeek?.(line.time)}
                disabled={!onSeek || !track?.playUrl || (track.status && track.status !== 'ready')}
                type="button"
              >
                {line.text}
              </button>
            ))}
          </div>
        ) : (
          <p className={`library-lyrics-message${error ? ' error' : ''}`}>
            {error
              || (instrumental
                ? 'Инструментальная композиция — текста песни нет.'
                : loading
                ? 'Загружаем ваш LRC…'
                : !track
                  ? 'Запустите трек из медиатеки, чтобы просматривать его текст.'
                  : canManage
                    ? 'LRCLIB не нашёл текст. Можно загрузить личный LRC-файл.'
                    : 'Добавьте трек в свою медиатеку, чтобы загрузить личный LRC-файл.')}
          </p>
        )}
      </div>

      <div className="library-lyrics-footnote">
        <span>ЛИЧНЫЙ LRC ПЕРЕКРЫВАЕТ ОБЩИЙ ТЕКСТ LRCLIB</span>
        <span>{lines.length ? `${lines.length} строк` : ''}</span>
      </div>

      {isAddModalOpen && (
        <div
          className="lyrics-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !uploading && !searching) {
              setIsAddModalOpen(false);
            }
          }}
        >
          <div
            className="lyrics-modal glass"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lyrics-modal-title"
          >
            <div className="lyrics-modal-heading">
              <h2 id="lyrics-modal-title">Добавить текст песни</h2>
              <button
                className="lyrics-modal-close"
                type="button"
                aria-label="Закрыть"
                disabled={uploading || searching}
                onClick={() => setIsAddModalOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="lyrics-modal-tabs" role="group" aria-label="Источник текста">
              <button
                type="button"
                className={lyricsMode === 'search' ? 'active' : ''}
                aria-pressed={lyricsMode === 'search'}
                onClick={() => {
                  setLyricsMode('search');
                  setModalError('');
                }}
              >
                Поиск
              </button>
              <button
                type="button"
                className={lyricsMode === 'file' ? 'active' : ''}
                aria-pressed={lyricsMode === 'file'}
                onClick={() => {
                  setLyricsMode('file');
                  setModalError('');
                }}
              >
                Свой LRC
              </button>
            </div>

            {lyricsMode === 'search' ? (
              <>
                <form className="lyrics-search-form" onSubmit={handleSearch}>
                  <label htmlFor="lyrics-search-query">Название песни или исполнитель</label>
                  <div className="lyrics-search-controls">
                    <input
                      id="lyrics-search-query"
                      type="search"
                      maxLength={200}
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Например, Artist — Song"
                    />
                    <button className="btn btn-accent" type="submit" disabled={searching || uploading}>
                      {searching ? 'Ищем…' : 'Искать'}
                    </button>
                  </div>
                </form>
                <div className="lyrics-search-results" aria-live="polite">
                  {searchResults.map((result, index) => {
                    const preview = parseLrc(result.syncedLyrics).lines
                      .slice(0, 2)
                      .map((line) => line.text)
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <button
                        className="lyrics-search-result"
                        type="button"
                        key={`${result.id || 'result'}-${index}`}
                        disabled={uploading}
                        onClick={() => handleSelectSearchResult(result)}
                      >
                        <span className="lyrics-search-result-info">
                          <strong>{result.trackName || 'Без названия'}</strong>
                          <span>{[result.artistName, result.albumName].filter(Boolean).join(' · ')}</span>
                          {preview && <small>{preview}</small>}
                        </span>
                        <span className="lyrics-search-result-action">
                          {uploading ? 'Сохранение…' : 'Выбрать'}
                        </span>
                      </button>
                    );
                  })}
                  {!searching && searchResults.length === 0 && !modalError && (
                    <p className="lyrics-search-empty">
                      {hasSearched
                        ? 'Синхронизированные тексты не найдены. Попробуйте изменить запрос.'
                        : 'Найдите текст по названию или исполнителю песни.'}
                    </p>
                  )}
                  {searchResults.length === 0 && !searching && modalError && (
                    <p className="lyrics-search-empty">Попробуйте изменить запрос.</p>
                  )}
                </div>
              </>
            ) : (
              <div className="lyrics-file-picker">
                <i className="fa-solid fa-cloud-arrow-up" aria-hidden="true" />
                <strong>Загрузите свой файл .lrc</strong>
                <span>Файл с временными метками, размером до 1 МБ</span>
                <button
                  className="btn btn-accent"
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? 'Сохранение…' : 'Выбрать файл'}
                </button>
              </div>
            )}

            {modalError && <p className="lyrics-modal-error" role="alert">{modalError}</p>}
            <div className="lyrics-modal-footer">
              <button
                className="btn"
                type="button"
                disabled={uploading || searching}
                onClick={() => setIsAddModalOpen(false)}
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
