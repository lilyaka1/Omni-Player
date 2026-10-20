import { useEffect, useMemo, useRef } from 'react';

export default function Lyrics({ track, currentTime = 0, onSeek, lyrics = null }) {
  const activeLineRef = useRef(null);
  const lines = useMemo(() => {
    const sourceLines = Array.isArray(lyrics) ? lyrics : lyrics?.lines;
    if (!Array.isArray(sourceLines)) return [];

    return sourceLines
      .filter((line) => Number.isFinite(line?.time) && typeof line?.text === 'string')
      .map((line) => ({ time: line.time, text: line.text }))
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

  return (
    <section id="lyrics-panel" className="library-lyrics glass glass-secondary" aria-label="Текст песни">
      <div className="library-lyrics-heading">
        <div>
          <div className="section-panel-title"><i className="fa-solid fa-microphone-lines" /> Lyrics</div>
          <p className="library-lyrics-source">
            {track?.title ? `${track.title}${track.artist ? ` — ${track.artist}` : ''}` : 'Синхронизированный текст песни'}
          </p>
        </div>
        <span className={`library-lyrics-status${lines.length ? ' active' : ''}`}>
          <span /> {lines.length ? 'LRC' : 'ОЖИДАНИЕ'}
        </span>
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
          <p className="library-lyrics-message">
            {!track
              ? 'Запустите трек из медиатеки, чтобы просматривать его текст.'
              : 'Текст песни пока не подключён. После появления источника LRC-строки будут переданы сюда.'}
          </p>
        )}
      </div>

      <div className="library-lyrics-footnote">
        <span>ТЕКСТ LRC БУДЕТ ПЕРЕДАВАТЬСЯ В КОМПОНЕНТ ГОТОВЫМИ СТРОКАМИ</span>
        <span>{lines.length ? `${lines.length} строк` : ''}</span>
      </div>
    </section>
  );
}
