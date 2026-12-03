"""Tracks domain service — SoundCloud/YouTube search and stream URL resolution."""
import asyncio
from typing import List, Dict, Optional
import os
import threading
import yt_dlp
import httpx
from spotdl.utils.spotify import SpotifyClient

from app.room.providers.soundcloud import soundcloud_client


async def search_soundcloud(query: str, limit: int = 10) -> List[Dict]:
    """Поиск треков на SoundCloud."""
    results = await soundcloud_client.search_tracks(query, limit=min(limit, 50))
    tracks = []
    for track in results:
        track_page_url = track.get("track_page_url", "")
        availability = track.get("availability") or "unknown"
        source_id = str(track.get("id") or track_page_url)
        tracks.append({
            "id": f"soundcloud:{source_id}",
            "provider": "soundcloud",
            "source_id": track.get("id"),
            "title": track.get("title", "Unknown"),
            "artist": track.get("artist", "Unknown"),
            "duration": track.get("duration"),
            "duration_ms": int(float(track.get("duration") or 0) * 1000),
            "source": "soundcloud",
            # availability: FULL | PREVIEW_ONLY | RESTRICTED | UNKNOWN
            "source_track_id": track_page_url,
            "url": track.get("url", ""),
            "thumbnail": track.get("thumbnail", ""),
            "genre": track.get("genre", ""),
            "track_page_url": track_page_url,
            "permalink_url": track_page_url,
            "availability": availability.upper(),
            "is_preview": bool(track.get("is_preview", False)),
        })
    return tracks


async def search_youtube(query: str, limit: int = 10) -> List[Dict]:
    """Поиск треков на YouTube."""
    def _sync() -> List[Dict]:
        ydl_opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": "in_playlist",
            "skip_download": True,
        }
        tracks: List[Dict] = []
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
            if info and "entries" in info:
                for entry in info["entries"][:limit]:
                    video_id = entry.get("id", "")
                    thumbnail = (
                        f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"
                        if video_id else ""
                    )
                    page_url = entry.get("url", "") or f"https://www.youtube.com/watch?v={video_id}"
                    tracks.append({
                        "id": video_id,
                        "provider": "youtube",
                        "title": entry.get("title", "Unknown"),
                        "artist": entry.get("uploader", "Unknown Channel"),
                        "duration": entry.get("duration", 0),
                        "duration_ms": int(float(entry.get("duration") or 0) * 1000),
                        "source_track_id": video_id,
                        "page_url": page_url,
                        "permalink_url": page_url,
                        "source": "youtube",
                        "availability": "FULL" if video_id else "UNKNOWN",
                        "is_preview": False,
                        "thumbnail": thumbnail,
                        "description": entry.get("description", ""),
                    })
        return tracks

    return await asyncio.to_thread(_sync)


async def search_deezer(query: str, limit: int = 10) -> List[Dict]:
    """Search Deezer public catalog metadata."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                "https://api.deezer.com/search",
                params={"q": query, "limit": min(limit, 50)},
                headers={"Accept": "application/json"},
            )
            response.raise_for_status()
            payload = response.json()
    except Exception as exc:
        print(f"⚠️ Deezer search failed: {exc}")
        return []

    tracks: List[Dict] = []
    for item in (payload or {}).get("data", [])[:limit]:
        track_id = str(item.get("id") or "")
        permalink = item.get("link") or ""
        artist = item.get("artist", {}).get("name") if isinstance(item.get("artist"), dict) else None
        album = item.get("album", {})
        thumbnail = album.get("cover_xl") or album.get("cover_big") or album.get("cover_medium") or ""
        preview_url = item.get("preview") or ""
        duration_seconds = int(item.get("duration") or 0)
        if not track_id:
            continue
        tracks.append({
            "id": f"deezer:{track_id}",
            "provider": "deezer",
            "source": "deezer",
            "source_track_id": track_id,
            "title": item.get("title") or item.get("title_short") or "Unknown",
            "artist": artist or "Unknown",
            "artists": [artist] if artist else ["Unknown"],
            "duration": duration_seconds,
            "duration_ms": duration_seconds * 1000,
            "thumbnail": thumbnail,
            "thumbnail_url": thumbnail,
            "permalink_url": permalink,
            "preview_url": preview_url,
            "availability": "PREVIEW_ONLY" if preview_url else "METADATA_ONLY",
            "is_preview": bool(preview_url),
        })
    return tracks


async def search_spotify(query: str, limit: int = 10) -> List[Dict]:
    """Search Spotify through spotDL's Spotify client."""
    return await asyncio.to_thread(_search_spotify_sync, query, limit)


_spotdl_init_lock = threading.Lock()


def _get_spotdl_client():
    client_id = os.getenv("SPOTIFY_CLIENT_ID")
    client_secret = os.getenv("SPOTIFY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return None
    with _spotdl_init_lock:
        try:
            return SpotifyClient()
        except Exception:
            return SpotifyClient.init(
                client_id=client_id,
                client_secret=client_secret,
                # Keep spotDL's client/cache initialized between searches.  The
                # uncached mode makes the first search pay the full setup cost.
                no_cache=False,
                # The official Web API is substantially faster and stable for
                # catalog search; credentials are already required by spotDL.
                use_official_api=True,
            )


def _search_spotify_sync(query: str, limit: int) -> List[Dict]:
    client = _get_spotdl_client()
    if client is None:
        return []
    # Spotify's Web API accepts at most 10 items per search request, while the
    # combined search endpoint may ask providers for up to 50.
    response = client.search(query, type="track", limit=min(limit, 10))
    items = (response or {}).get("tracks", {}).get("items", [])[:limit]
    return [
        {
            "id": f"spotify:{item['id']}",
            "provider": "spotify",
            "source": "spotify",
            "source_track_id": item["id"],
            "title": item.get("name", "Unknown"),
            "artist": ", ".join(a.get("name", "Unknown") for a in item.get("artists", [])),
            "artists": [a.get("name", "Unknown") for a in item.get("artists", [])],
            "duration": round((item.get("duration_ms") or 0) / 1000),
            "duration_ms": item.get("duration_ms") or 0,
            "thumbnail": (item.get("album", {}).get("images") or [{}])[0].get("url", ""),
            "permalink_url": item.get("external_urls", {}).get("spotify", ""),
            "availability": "METADATA_ONLY",
            "is_preview": False,
        }
        for item in items
        if item.get("id")
    ]


async def search_all(query: str, providers: List[str], limit: int = 20) -> Dict[str, List[Dict]]:
    """Run provider searches independently; one failure never cancels others."""
    functions = {
        "deezer": search_deezer,
        "spotify": search_spotify,
        "youtube": search_youtube,
        "soundcloud": search_soundcloud,
    }
    selected = [name for name in providers if name in functions]
    results = await asyncio.gather(
        *(
            asyncio.wait_for(
                functions[name](query, limit=limit),
                timeout=5 if name == "spotify" else 10,
            )
            for name in selected
        ),
        return_exceptions=True,
    )
    grouped = {
        name: (value if isinstance(value, list) else [])
        for name, value in zip(selected, results)
    }

    # Deezer is the primary catalog source. Preserve it as metadata and attach
    # a real audio match only when YouTube exposes a title-compatible result.
    youtube_tracks = grouped.get("youtube", [])
    for deezer_track in grouped.get("deezer", []):
        deezer_title = " ".join(
            str(deezer_track.get("title") or "").lower().replace("-", " ").split()
        )
        deezer_artist = " ".join(
            str(deezer_track.get("artist") or "").lower().replace("-", " ").split()
        )
        match = None
        for youtube_track in youtube_tracks:
            youtube_title = " ".join(
                str(youtube_track.get("title") or "").lower().replace("-", " ").split()
            )
            if deezer_title and deezer_title in youtube_title:
                if not deezer_artist or deezer_artist in youtube_title:
                    match = youtube_track
                    break
        if match:
            deezer_track["playback_url"] = match.get("permalink_url") or match.get("page_url")
            deezer_track["audio_provider"] = "youtube"
            deezer_track["availability"] = "FULL"
            deezer_track["is_preview"] = False
    return grouped


async def get_track_info(source_track_id: str) -> Optional[Dict]:
    """Получить полную информацию и stream URL трека с SoundCloud."""
    return await soundcloud_client.get_track_info(source_track_id)


async def get_youtube_stream_url(video_id: str) -> str:
    """Получить прямой stream URL для YouTube-видео."""
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "format": "bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio/best",
        "socket_timeout": 30,
    }
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(
                f"https://youtube.com/watch?v={video_id}", download=False
            )
            if info:
                if "url" in info:
                    return info["url"]
                if info.get("formats"):
                    url = info["formats"][0].get("url", "")
                    if url:
                        return url
    except Exception as e:
        print(f"⚠️ YouTube extraction failed: {e}")
    return ""
