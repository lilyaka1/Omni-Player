"""
Track service for music player
Handles track metadata extraction and library management
"""
import asyncio
import os
import threading
import re
import subprocess
import json
import shutil
import tempfile
from pathlib import Path
from datetime import datetime, timedelta
from typing import Dict, Optional, List
from sqlalchemy.orm import Session
from sqlalchemy import and_
import yt_dlp
import httpx
from spotdl.download.downloader import Downloader
from spotdl.types.song import Song
from spotdl.utils.spotify import SpotifyClient

import hashlib
import mimetypes

from app.database.models import (
    Track,
    TrackLyrics,
    UserTrack,
    UserTrackOverride,
    Playlist,
    PlaylistTrack,
    SourceEnum,
    MediaAsset,
)
from app.core.storage import get_storage
from app.core.config import get_settings
from app.services.metadata import split_artist_title

settings = get_settings()
_spotify_client_lock = threading.Lock()


def _get_spotify_client():
    """Return spotDL's singleton Spotify client without reinitializing it."""
    with _spotify_client_lock:
        try:
            return SpotifyClient()
        except Exception:
            return SpotifyClient.init(
                client_id=os.getenv('SPOTIFY_CLIENT_ID'),
                client_secret=os.getenv('SPOTIFY_CLIENT_SECRET'),
                no_cache=True,
            )


def parse_url(url: str) -> tuple[SourceEnum, str]:
    """Извлечь source и track_id из URL"""
    if 'soundcloud.com' in url:
        # Простой парсинг, можно улучшить
        parts = url.split('/')
        track_id = parts[-1] if parts else url
        return SourceEnum.SOUNDCLOUD, track_id
    elif 'deezer.com' in url:
        match = re.search(r"/(?:track|us/track|[a-z]{2}/track)/(\d+)", url)
        if not match:
            raise ValueError("A Deezer track URL is required")
        return SourceEnum.DEEZER, match.group(1)
    elif 'youtube.com' in url or 'youtu.be' in url or 'open.spotify.com' in url:
        # Простой парсинг
        if 'v=' in url:
            track_id = url.split('v=')[1].split('&')[0]
        else:
            track_id = url.split('/')[-1]
        return SourceEnum.YOUTUBE, track_id
    else:
        return SourceEnum.SOUNDCLOUD, url  # fallback


class TrackService:
    """Сервис для работы с метаданными треков"""
    
    def __init__(self, db: Session):
        self.db = db
    
    async def add_track_to_library(
        self,
        user_id: int,
        track_url: str,
        target_downloads_dir: Optional[str] = None,
    ) -> Track:
        """
        Добавить трек в библиотеку пользователя
        Если трек новый - извлечь метаданные через yt-dlp
        """
        source, track_id = parse_url(track_url)
        
        # Проверить: трек уже есть?
        existing = self.db.query(Track).filter(
            Track.source == source,
            Track.source_track_id == track_id
        ).first()
        
        if existing:
            # Обновить stream_url если протух
            if existing.stream_url_expires_at < datetime.utcnow():
                existing = await self.refresh_stream_url(existing)
            if source == SourceEnum.DEEZER and not existing.duration:
                # Older imported Deezer rows may predate duration metadata.
                metadata = await self._extract_metadata(track_url)
                existing.duration = metadata.get("duration") or existing.duration
                existing.title = existing.title or metadata.get("title")
                existing.artist = existing.artist or metadata.get("artist")
                existing.album = existing.album or metadata.get("album")
                existing.thumbnail_url = existing.thumbnail_url or metadata.get("thumbnail")
                self.db.commit()
                self.db.refresh(existing)
            if source == SourceEnum.DEEZER and (
                not existing.local_file_path or not Path(existing.local_file_path).is_file()
            ):
                dl_result = await self._download_audio(
                    track_url,
                    {},
                    target_downloads_dir=target_downloads_dir,
                )
                if not isinstance(dl_result, dict) or not dl_result.get("local_path"):
                    raise RuntimeError("Deezer DL did not return a local audio file")
                existing.local_file_path = dl_result["local_path"]
                existing.media_asset_id = dl_result.get("media_asset_id")
                existing.canonical_key = dl_result.get("canonical")
                existing.processing_status = "ready"
                existing.processing_progress = 100
                self.db.commit()
                self.db.refresh(existing)
                from app.services.ingest_state import complete_success
                complete_success(existing.id, existing.local_file_path, None, None)
        else:
            # Создать Track из метаданных без скачивания (download worker будет работать в фоне)
            existing = await self.create_track_from_url(
                track_url,
                download=True,
                target_downloads_dir=target_downloads_dir,
            )

            # background ingestion will be handled by the centralized ingest worker
        
        # Добавить в библиотеку юзера (если еще нет)
        user_track = self.db.query(UserTrack).filter(
            UserTrack.user_id == user_id,
            UserTrack.track_id == existing.id
        ).first()
        
        if not user_track:
            user_track = UserTrack(user_id=user_id, track_id=existing.id)
            self.db.add(user_track)
            self.db.commit()
        
        return existing
    
    async def create_track_from_url(
        self,
        url: str,
        download: bool = True,
        target_downloads_dir: Optional[str] = None,
    ) -> Track:
        """Создать Track из URL (извлечь метаданные и опционально скачать файл)"""
        info = await self._extract_metadata(url)
        
        source, track_id = parse_url(url)
        
        # Скачать аудиофайл если download=True
        local_file_path = None
        media_asset_id = None
        canonical_key = None
        if download:
            dl_result = await self._download_audio(
                url,
                info,
                target_downloads_dir=target_downloads_dir,
            )
            if isinstance(dl_result, dict):
                local_file_path = dl_result.get('local_path')
                media_asset_id = dl_result.get('media_asset_id')
                canonical_key = dl_result.get('canonical')
            else:
                local_file_path = dl_result
        
        title, artist = split_artist_title(
            info.get('title', 'Unknown'),
            info.get('uploader') or info.get('artist') or info.get('channel'),
        )

        track = Track(
            source=source,
            source_track_id=track_id,
            source_page_url=url,
            title=title,
            artist=artist,
            duration=info.get('duration'),
            stream_url=info.get('url', ''),
            stream_url_expires_at=datetime.utcnow() + timedelta(hours=24),
            thumbnail_url=info.get('thumbnail'),
            bitrate=info.get('abr', 128),
            codec=info.get('acodec', 'mp3'),
            album=info.get('album'),
            genre=info.get('genre'),
            year=info.get('release_year'),
            local_file_path=local_file_path,
            canonical_key=canonical_key,
            media_asset_id=media_asset_id,
            processing_status=('ready' if local_file_path else ('ready' if info.get('url') else 'processing')),
            processing_progress=(100 if local_file_path else (100 if info.get('url') else 0)),
        )
        self.db.add(track)
        self.db.commit()
        self.db.refresh(track)
        # If we downloaded a local file, do NOT set `track.stream_url` here.
        # Instead finalize ingestion so a TrackAsset is created and playability
        # is determined by TrackAsset.status == 'ready'.
        if local_file_path:
            try:
                from app.services.ingest_state import complete_success
                complete_success(track.id, local_file_path, None, None)
            except Exception:
                # If ingestion finalization fails, leave the track record
                # without an internal playable URL; ingestion worker can retry.
                pass
        return track
    
    async def refresh_stream_url(self, track: Track) -> Track:
        """Обновить stream_url при протухании"""
        info = await self._extract_metadata(track.source_page_url)
        track.stream_url = info.get('url', track.stream_url)
        track.stream_url_expires_at = datetime.utcnow() + timedelta(hours=24)
        self.db.commit()
        self.db.refresh(track)
        return track
    
    async def _extract_metadata(self, url: str) -> Dict:
        """Получить metadata через yt-dlp"""
        if 'deezer.com' in url:
            _, track_id = parse_url(url)
            try:
                async with httpx.AsyncClient(timeout=15.0) as client:
                    response = await client.get(f"https://api.deezer.com/track/{track_id}")
                    response.raise_for_status()
                    item = response.json()
            except Exception as exc:
                raise ValueError(f"Could not load Deezer metadata: {exc}") from exc
            if not item or item.get("error"):
                raise ValueError("Deezer track was not found")
            artist = (item.get("artist") or {}).get("name") or "Unknown"
            album = item.get("album") or {}
            return {
                "title": item.get("title") or "Unknown",
                "uploader": artist,
                "artist": artist,
                "duration": item.get("duration"),
                "thumbnail": album.get("cover_xl") or album.get("cover_big") or album.get("cover_medium"),
                "album": album.get("title"),
                "release_year": int((item.get("release_date") or "")[:4]) if (item.get("release_date") or "")[:4].isdigit() else None,
                "acodec": "mp3",
                "abr": 320,
            }
        if 'open.spotify.com' in url and '/track/' in url:
            def _spotdl_metadata():
                _get_spotify_client()
                song = Song.from_url(url)
                return {
                    'title': song.name,
                    'uploader': song.artist,
                    'artist': song.artist,
                    'duration': song.duration,
                    'thumbnail': song.cover_url,
                    'album': song.album_name,
                    'release_year': song.year,
                    'spotify_song': song,
                }
            return await asyncio.to_thread(_spotdl_metadata)

        def _sync_extract():
            ydl_opts = {
                'quiet': True,
                'no_warnings': True,
                'extract_flat': False,
                'format': 'bestaudio/best',
            }
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                try:
                    return ydl.extract_info(url, download=False)
                except Exception as e:
                    print(f"Error extracting metadata: {e}")
                    return {}
        
        return await asyncio.to_thread(_sync_extract)
    
    async def _download_audio(
        self,
        url: str,
        info: Dict,
        target_downloads_dir: Optional[str] = None,
    ) -> Optional[str]:
        """Скачать аудиофайл локально.

        Deezer links are intentionally handled here (the personal-library
        pipeline) and never by the room downloader.
        """
        if 'deezer.com' in url:
            return await self._download_deezer_audio(url, target_downloads_dir)
        if 'open.spotify.com' in url and '/track/' in url:
            def _spotdl_download():
                downloads_dir = Path(target_downloads_dir or settings.DOWNLOADS_DIR)
                downloads_dir.mkdir(parents=True, exist_ok=True)

                # spotDL resolves the Spotify metadata to a matching YouTube Music
                # source and downloads the audio from there.
                _get_spotify_client()
                song = info.get('spotify_song') or Song.from_url(url)
                downloader = Downloader({
                    'audio_providers': ['youtube-music'],
                    'output': str(downloads_dir / '{artists} - {title}.{output-ext}'),
                    'format': 'mp3',
                    'bitrate': '192k',
                    'lyrics_providers': [],
                    'overwrite': 'skip',
                    'threads': 1,
                })
                _, downloaded = downloader.download_song(song)
                if not downloaded or not Path(downloaded).exists():
                    return None
                final_path = Path(downloaded)
                sha256 = hashlib.sha256()
                with final_path.open('rb') as fh:
                    for chunk in iter(lambda: fh.read(8192), b''):
                        sha256.update(chunk)
                canonical = sha256.hexdigest()
                storage = get_storage()
                stored_path = storage.save_file(str(final_path), dest_name=final_path.name)
                return {'final_path': stored_path, 'canonical': canonical}

            try:
                result = await asyncio.to_thread(_spotdl_download)
            except Exception as exc:
                print(f"Error downloading Spotify track with spotDL: {exc}")
                return None
            if not result:
                return None
            existing_asset = self.db.query(MediaAsset).filter(
                MediaAsset.canonical_key == result['canonical']
            ).first()
            if existing_asset:
                media_asset = existing_asset
            else:
                final_path = result['final_path']
                media_asset = MediaAsset(
                    storage_path=str(final_path),
                    size=os.path.getsize(final_path),
                    mime='audio/mpeg',
                    canonical_key=result['canonical'],
                )
                self.db.add(media_asset)
                self.db.commit()
                self.db.refresh(media_asset)
            return {'local_path': result['final_path'], 'media_asset_id': media_asset.id, 'canonical': result['canonical']}

        def _sync_download():
            try:
                # Создать папку downloads если не существует
                downloads_dir = Path(target_downloads_dir or settings.DOWNLOADS_DIR)
                downloads_dir.mkdir(parents=True, exist_ok=True)
                
                # Безопасное имя файла
                title = info.get('title', 'unknown').replace('/', '_').replace('\\', '_')
                filename = f"{title}.%(ext)s"
                output_path = str(downloads_dir / filename)
                
                ydl_opts = {
                    'format': 'bestaudio/best',
                    'outtmpl': output_path,
                    'quiet': True,
                    'no_warnings': True,
                    'postprocessors': [{
                        'key': 'FFmpegExtractAudio',
                        'preferredcodec': 'mp3',
                        'preferredquality': '192',
                    }],
                }
                
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    ydl.download([url])
                    
                # Найти скачанный файл
                final_path = str(downloads_dir / f"{title}.mp3")
                if not os.path.exists(final_path):
                    return None

                # Вычислить canonical_key (sha256)
                sha256 = hashlib.sha256()
                with open(final_path, 'rb') as fh:
                    for chunk in iter(lambda: fh.read(8192), b""):
                        sha256.update(chunk)
                canonical = sha256.hexdigest()

                # Сохранить/записать в Storage (LocalStorage копирует в DOWNLOADS_DIR по умолчанию)
                storage = get_storage()
                # Use filename from final_path
                dest_name = os.path.basename(final_path)
                stored_path = storage.save_file(final_path, dest_name=dest_name)

                # Create or reuse MediaAsset in DB (we will do DB-level operations outside thread)
                return {
                    'final_path': stored_path,
                    'canonical': canonical,
                }
                    
            except Exception as e:
                print(f"Error downloading audio: {e}")
                return None
        result = await asyncio.to_thread(_sync_download)
        if not result:
            return None

        # DB operations: create or reuse MediaAsset
        final_path = result['final_path']
        canonical = result['canonical']

        # Check existing asset
        existing_asset = self.db.query(MediaAsset).filter(
            MediaAsset.canonical_key == canonical
        ).first()

        if existing_asset:
            media_asset = existing_asset
        else:
            size = os.path.getsize(final_path) if os.path.exists(final_path) else None
            mime = mimetypes.guess_type(final_path)[0] if final_path else None
            media_asset = MediaAsset(
                storage_path=str(final_path),
                size=size,
                mime=mime,
                canonical_key=canonical,
            )
            self.db.add(media_asset)
            self.db.commit()
            self.db.refresh(media_asset)

        return {'local_path': final_path, 'media_asset_id': media_asset.id, 'canonical': canonical}

    async def _download_deezer_audio(
        self,
        url: str,
        target_downloads_dir: Optional[str] = None,
    ) -> Optional[Dict]:
        """Download a Deezer URL with GoFi, then register its audio asset."""
        downloads_dir = Path(target_downloads_dir or settings.DOWNLOADS_DIR).resolve()
        downloads_dir.mkdir(parents=True, exist_ok=True)

        def _sync_download():
            arl = (settings.DEEZER_ARL or os.getenv("DEEZER_ARL") or "").strip()
            if not arl:
                raise RuntimeError("Deezer authorization is missing. Set DEEZER_ARL and restart Omniplayer.")
            quality = str(settings.DEEZER_QUALITY).strip().lower()
            if quality not in {"128", "320", "flac"}:
                raise RuntimeError("DEEZER_QUALITY must be 128, 320, or flac")

            audio_extensions = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav"}
            # Isolate each invocation: album/playlist files and covers cannot be
            # confused with another import, and Omniplayer only sees complete files.
            with tempfile.TemporaryDirectory(prefix="omniplayer-deezer-") as temp_name:
                staging = Path(temp_name)
                config_path = staging / "d-fi.config.json"
                # GoFi resolves saveLayout relative to its process directory. Use
                # absolute paths so output is deterministic across releases/builds.
                output_template = str(
                    staging / "{ART_NAME}" / "{ALB_TITLE|TITLE}" /
                    "{TRACK_NUMBER} - {SNG_TITLE}"
                )
                config_path.write_text(json.dumps({
                    "saveLayout": {
                        "track": "{ART_NAME}/{ALB_TITLE|TITLE}/{TRACK_NUMBER} - {SNG_TITLE}",
                        "album": "{ART_NAME}/{ALB_TITLE|TITLE}/{TRACK_NUMBER} - {SNG_TITLE}",
                        "artist": "{ART_NAME}/{ALB_TITLE|TITLE}/{TRACK_NUMBER} - {SNG_TITLE}",
                        "playlist": "{ART_NAME}/{TITLE}/{TRACK_NUMBER} - {SNG_TITLE}",
                    },
                    "cover": {"mode": "both", "fileName": "cover.jpg"},
                    "fallbackQuality": True,
                }), encoding="utf-8")
                command = [
                    "d-fi", "--quality", quality, "--url", url,
                    "--headless", "--config-file", str(config_path),
                    "--output", output_template,
                ]
                child_env = os.environ.copy()
                child_env["DEEZER_ARL"] = arl
                try:
                    completed = subprocess.run(
                        command, cwd=staging, env=child_env,
                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE, text=True,
                        timeout=settings.DEEZER_DL_TIMEOUT_SECONDS, check=False,
                    )
                except FileNotFoundError as exc:
                    raise RuntimeError("GoFi (d-fi) is not installed or is not on PATH") from exc
                except subprocess.TimeoutExpired as exc:
                    raise RuntimeError("GoFi Deezer download timed out") from exc
                output = f"{completed.stderr or ''}\n{completed.stdout or ''}".lower()
                if completed.returncode != 0:
                    if any(token in output for token in ("invalid arl", "invalid cookie", "unauthorized", "authentication")):
                        raise RuntimeError("Deezer authorization failed. Check DEEZER_ARL.")
                    if "quality" in output and any(token in output for token in ("unavailable", "not available", "unsupported")):
                        raise RuntimeError(f"Requested Deezer quality ({quality}) is unavailable")
                    detail = (completed.stderr or completed.stdout or "unknown GoFi error").strip()[-500:]
                    # Do not expose environment values in errors.
                    raise RuntimeError(f"GoFi Deezer download failed: {detail.replace(arl, '[redacted]')}")

                created = sorted(
                    (path for path in staging.rglob("*") if path.is_file() and path.suffix.lower() in audio_extensions),
                    key=lambda path: path.as_posix(),
                )
                if not created:
                    # Preserve both streams: GoFi versions differ in whether
                    # they report skipped/unavailable tracks on stdout or stderr.
                    detail = "\n".join(
                        part.strip() for part in (completed.stderr, completed.stdout) if part and part.strip()
                    )[-1200:]
                    detail = detail.replace(arl, "[redacted]")
                    suffix = f". GoFi output: {detail}" if detail else ". GoFi returned no output"
                    raise RuntimeError(
                        f"GoFi completed without creating an audio file{suffix}. "
                        "Check Deezer ARL, track availability, and requested quality."
                    )
                # The current API importer represents one track per request;
                # collection imports are handled by the collection endpoint.
                if len(created) > 1:
                    raise RuntimeError(
                        "This Omniplayer endpoint imports one track at a time; use a track URL instead of an album or playlist URL"
                    )
                source_path = created[0]
                digest = hashlib.sha256()
                with source_path.open("rb") as fh:
                    for chunk in iter(lambda: fh.read(8192), b""):
                        digest.update(chunk)
                canonical = digest.hexdigest()
                # Content-addressed names prevent overwrites and make repeat
                # imports reuse the same physical asset.
                final_path = downloads_dir / f"deezer_{canonical[:20]}{source_path.suffix.lower()}"
                if not final_path.exists():
                    temp_dest = final_path.with_suffix(final_path.suffix + ".part")
                    shutil.copy2(source_path, temp_dest)
                    os.replace(temp_dest, final_path)
                return {"final_path": str(final_path), "canonical": canonical}

        result = await asyncio.to_thread(_sync_download)

        existing_asset = self.db.query(MediaAsset).filter(
            MediaAsset.canonical_key == result["canonical"]
        ).first()
        if existing_asset:
            media_asset = existing_asset
        else:
            final_path = result["final_path"]
            media_asset = MediaAsset(
                storage_path=final_path,
                size=os.path.getsize(final_path),
                mime=mimetypes.guess_type(final_path)[0] or "audio/mpeg",
                canonical_key=result["canonical"],
            )
            self.db.add(media_asset)
            self.db.commit()
            self.db.refresh(media_asset)
        return {
            "local_path": result["final_path"],
            "media_asset_id": media_asset.id,
            "canonical": result["canonical"],
        }
    
    def get_user_library(self, user_id: int, skip: int = 0, limit: int = 100) -> List[Dict]:
        """Получить библиотеку пользователя"""
        results = (
            self.db.query(Track, UserTrack, UserTrackOverride, TrackLyrics)
            .join(UserTrack, Track.id == UserTrack.track_id)
            .outerjoin(
                UserTrackOverride,
                and_(
                    UserTrackOverride.user_id == UserTrack.user_id,
                    UserTrackOverride.track_id == UserTrack.track_id,
                ),
            )
            .outerjoin(TrackLyrics, TrackLyrics.track_id == Track.id)
            .filter(UserTrack.user_id == user_id)
            .order_by(UserTrack.added_at.desc())
            .offset(skip)
            .limit(limit)
            .all()
        )
        
        return [
            {
                "track": {
                    "id": track.id,
                    "title": override.title if override and override.title is not None else track.title,
                    "artist": override.artist if override and override.artist is not None else track.artist,
                    "album": override.album if override and override.album is not None else track.album,
                    "genre": override.genre if override and override.genre is not None else track.genre,
                    "year": override.year if override and override.year is not None else track.year,
                    "duration": track.duration,
                    "stream_url": track.stream_url,
                    "source_page_url": track.source_page_url,
                    "thumbnail_url": override.cover_url if override and override.cover_url else track.thumbnail_url,
                    "source": track.source.value if hasattr(track.source, "value") else str(track.source),
                    "local_file_path": track.local_file_path,
                    "processing_status": track.processing_status,
                    "processing_progress": track.processing_progress,
                    "has_lyrics": bool(
                        (override and override.lrc_content)
                        or (track_lyrics and track_lyrics.lrc_content)
                    ),
                },
                "user_data": {
                    "added_at": user_track.added_at.isoformat(),
                    "is_favorite": user_track.is_favorite,
                    "play_count": user_track.play_count,
                    "last_played_at": user_track.last_played_at.isoformat() if user_track.last_played_at else None,
                }
            }
            for track, user_track, override, track_lyrics in results
        ]
    
    def increment_play_count(self, user_id: int, track_id: int):
        """Увеличить счётчик воспроизведений"""
        # Персональный счётчик
        user_track = self.db.query(UserTrack).filter(
            UserTrack.user_id == user_id,
            UserTrack.track_id == track_id
        ).first()
        
        if user_track:
            user_track.play_count += 1
            user_track.last_played_at = datetime.utcnow()
        
        # Глобальный счётчик
        track = self.db.query(Track).filter(Track.id == track_id).first()
        if track:
            track.total_plays += 1
            # Обновить unique_listeners
            unique_count = self.db.query(UserTrack).filter(
                UserTrack.track_id == track_id
            ).count()
            track.unique_listeners = unique_count
        
        self.db.commit()
    
    async def import_playlist(
        self,
        playlist_url: str,
        user_id: int,
        create_playlist: bool = True,
        is_album: bool = False
    ) -> Dict:
        """
        Импортировать плейлист (извлечь метаданные всех треков)
        Клиент затем сам скачает аудио
        """
        # Извлечь список треков
        def _extract_playlist():
            ydl_opts = {
                'quiet': True,
                'extract_flat': 'in_playlist',
                'skip_download': True,
            }
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                return ydl.extract_info(playlist_url, download=False)
        
        playlist_info = await asyncio.to_thread(_extract_playlist)
        
        if not playlist_info or 'entries' not in playlist_info:
            raise ValueError("Invalid playlist URL or no tracks found")
        
        # Создать Playlist в БД
        playlist_id = None
        if create_playlist:
            source, source_id = parse_url(playlist_url)
            playlist = Playlist(
                owner_id=user_id,
                name=playlist_info.get('title', 'Imported Playlist'),
                description=playlist_info.get('description', ''),
                thumbnail=playlist_info.get('thumbnail'),
                is_album=is_album,
                source=source,
                source_playlist_id=playlist_info.get('id')
            )
            self.db.add(playlist)
            self.db.flush()
            playlist_id = playlist.id
        
        tracks = []
        existing_count = 0
        new_count = 0
        
        for order, entry in enumerate(playlist_info['entries']):
            if not entry:
                continue
            
            track_url = entry.get('webpage_url') or entry.get('url')
            if not track_url:
                continue
            
            try:
                # Добавить трек в библиотеку
                track = await self.add_track_to_library(user_id, track_url)
                
                # Добавить в плейлист
                if playlist_id:
                    playlist_track = PlaylistTrack(
                        playlist_id=playlist_id,
                        track_id=track.id,
                        order=order
                    )
                    self.db.add(playlist_track)
                
                tracks.append({
                    "id": track.id,
                    "title": track.title,
                    "artist": track.artist,
                    "stream_url": track.stream_url,
                    "thumbnail_url": track.thumbnail_url,
                    "duration": track.duration
                })
                
                new_count += 1
            except Exception as e:
                print(f"Error importing track {track_url}: {e}")
                continue
        
        self.db.commit()
        
        return {
            "playlist_id": playlist_id,
            "tracks": tracks,
            "total_tracks": len(playlist_info['entries']),
            "existing_tracks": existing_count,
            "new_tracks": new_count
        }
