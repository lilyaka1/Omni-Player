import { useState, useCallback, useRef } from 'react';
import { authFetch } from '../utils/auth';
import { showToast } from '../utils/toast';

/**
 * Хук для независимого поиска по Deezer, Spotify, YouTube и SoundCloud.
 * Обрабатывает поисковые запросы и результаты
 */
export default function useSearch() {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSource, setSearchSource] = useState('youtube');
  const [searchResults, setSearchResults] = useState([]);
  const [providerResults, setProviderResults] = useState({ deezer: [], spotify: [], youtube: [], soundcloud: [] });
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
    setSearchResults([]);
    setProviderResults({ deezer: [], spotify: [], youtube: [], soundcloud: [] });
    setSearchErrors({});
    setProviderLoading({ deezer: true, spotify: true, youtube: true, soundcloud: true });

    const fetchProvider = async (provider) => {
      const response = await authFetch(
        `/api/player/search?q=${encodeURIComponent(query)}&source=${provider}`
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
      setProviderResults(prev => ({ ...prev, deezer: deezerTracks }));
      setSearchResults(deezerTracks);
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
    ['spotify', 'youtube', 'soundcloud'].forEach(async (provider) => {
      try {
        const tracks = await fetchProvider(provider);
        if (requestId !== requestIdRef.current) return;
        setProviderResults(prev => ({ ...prev, [provider]: tracks }));
        setSearchResults(prev => [...prev, ...tracks]);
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
  }, [searchQuery, searchSource]);

  return {
    searchQuery,
    setSearchQuery,
    searchSource,
    setSearchSource,
    searchResults,
    providerResults,
    searchErrors,
    searchLoading,
    providerLoading,
    doSearch,
  };
}
