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

  useEffect(() => {
    let cancelled = false;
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

  async function handleUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !track?.id || !canManage) return;

    setError('');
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
      showToast('LRC сохранён для вашего трека', 'success');
    } catch (uploadError) {
      setError(uploadError.message || 'Не удалось сохранить LRC');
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
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading
                  ? 'Сохранение…'
                  : lyricsSource === 'personal'
                    ? 'Заменить личный LRC'
                    : lines.length
                      ? 'Загрузить личный LRC'
                      : 'Загрузить LRC'}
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
    </section>
  );
}
