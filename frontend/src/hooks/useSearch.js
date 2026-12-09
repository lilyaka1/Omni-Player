import { useState, useCallback, useRef } from 'react';
import { authFetch } from '../utils/auth';
import { showToast } from '../utils/toast';

const OFFICIAL_LIMIT = 6;

function relevanceScore(track, query) {
  const title = String(track.title || track.name || '').toLowerCase();
  const artist = String(track.artist || track.uploader || '').toLowerCase();
  const normalizedQuery = query.toLowerCase();
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  let score = title === normalizedQuery ? 100 : 0;
  if (title.startsWith(normalizedQuery)) score += 60;
  else if (title.includes(normalizedQuery)) score += 40;
  if (artist === normalizedQuery) score += 30;
  else if (artist.includes(normalizedQuery)) score += 20;
  if (tokens.length && tokens.every((token) => title.includes(token) || artist.includes(token))) score += 25;
  return score;
}

function rankResults(query, tracks) {
  const seen = new Set();
  return tracks
    .map((track, index) => ({ track, index, score: relevanceScore(track, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(({ track }) => {
      const key = `${String(track.title || track.name || '').trim().toLowerCase()}|${String(track.artist || track.uploader || '').trim().toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, OFFICIAL_LIMIT)
    .map(({ track }) => track);
}

/**
 * Хук для независимого поиска по Deezer, Spotify, YouTube и SoundCloud.
 * Обрабатывает поисковые запросы и результаты
 */
export default function useSearch() {
  const [searchQuery, setSearchQuery] = useState('');
  const [officialResults, setOfficialResults] = useState([]);
  const [unofficialResults, setUnofficialResults] = useState([]);
  const [searchErrors, setSearchErrors] = useState({});
  const [searchLoading, setSearchLoading] = useState(false);
  const [providerLoading, setProviderLoading] = useState({});
  const requestIdRef = useRef(0);

  /**
   * Выполнение поиска треков
   */
  const doSearch = useCallback(async () => {
    const query = searchQuery.trim();
    
    if (!query) {
      showToast('Введите поисковый запрос', 'error');
      return;
    }

    const requestId = ++requestIdRef.current;
    setSearchLoading(true);
    setOfficialResults([]);
    setUnofficialResults([]);
    setSearchErrors({});
    setProviderLoading({ deezer: true, youtube: true, soundcloud: true });

    const fetchProvider = async (provider) => {
      const response = await authFetch(
        `/api/player/search?q=${encodeURIComponent(query)}&source=${provider}&limit=6`
      );
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || `${provider} search failed`);
      }
      const data = await response.json();
      return data.tracks || data.results || [];
    };

    try {
      // Deezer is fast and must be visible before slower yt-dlp-based searches.
      const deezerTracks = await fetchProvider('deezer');
      if (requestId !== requestIdRef.current) return;
      setOfficialResults(rankResults(query, deezerTracks).slice(0, OFFICIAL_LIMIT));
      setProviderLoading(prev => ({ ...prev, deezer: false }));
      setSearchLoading(false);
      if (!deezerTracks.length) {
        showToast('Ничего не найдено', 'info');
      }
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      console.error('Error searching tracks:', error);
      setSearchErrors({ deezer: error.message });
      setProviderLoading(prev => ({ ...prev, deezer: false }));
      setSearchLoading(false);
    }

    // Do not await slow providers: each section appears as soon as it is ready.
    ['youtube', 'soundcloud'].forEach(async (provider) => {
      try {
        const tracks = await fetchProvider(provider);
        if (requestId !== requestIdRef.current) return;
        setUnofficialResults(prev => rankResults(query, [...prev, ...tracks]));
      } catch (error) {
        if (requestId !== requestIdRef.current) return;
        console.error(`Error searching ${provider}:`, error);
        setSearchErrors(prev => ({ ...prev, [provider]: error.message }));
      } finally {
        if (requestId === requestIdRef.current) {
          setProviderLoading(prev => ({ ...prev, [provider]: false }));
        }
      }
    });
  }, [searchQuery]);

  const clearSearchResults = useCallback(() => {
    requestIdRef.current += 1;
    setOfficialResults([]);
    setUnofficialResults([]);
    setSearchErrors({});
    setSearchLoading(false);
    setProviderLoading({});
  }, []);

  return {
    searchQuery,
    setSearchQuery,
    searchResults: [...officialResults, ...unofficialResults],
    officialResults,
    unofficialResults,
    searchErrors,
    searchLoading,
    providerLoading,
    doSearch,
    clearSearchResults,
  };
}
