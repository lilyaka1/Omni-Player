"""
Music Player API routes
"""
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi import UploadFile, File
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from typing import Optional
from pydantic import BaseModel, Field
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4
import mimetypes
import os
import re
import httpx

from app.database.session import get_db
from app.core.dependencies import get_current_user, get_optional_current_user
from app.database.models import (
    User,
    Track,
    TrackLyrics,
    UserTrack,
    UserTrackOverride,
    Playlist,
    PlaylistTrack,
    SourceEnum,
)
from app.services.track_service import TrackService
from app.core.config import get_settings
from app.domains.tracks import service as tracks_service
from app.domains.auth.service import decode_token
from app.room.providers.soundcloud import soundcloud_client
from app.services.track_availability import classify_soundcloud_metadata, AvailabilityStatus

settings = get_settings()
CHUNK_SIZE = 1024 * 1024
MAX_LRC_SIZE = 1024 * 1024
LRCLIB_NEGATIVE_CACHE_TTL = timedelta(hours=24)
LRC_TIMESTAMP_PATTERN = re.compile(r"\[\d+:[0-5]?\d(?:[.,]\d{1,3})?\]")
COVERS_DIR = Path(__file__).resolve().parents[2] / "static" / "uploads" / "covers"
LRCLIB_API_URL = "https://lrclib.net/api/get"
LRCLIB_SEARCH_API_URL = "https://lrclib.net/api/search"


router = APIRouter(prefix="/api/player", tags=["player"])


def _sanitize_downloads_subdir(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    value = str(raw).strip().replace("\\", "/")
    if not value:
        return None
    value = value.strip("/")
    if not value:
        return None
    # Запрещаем выход из корневой папки downloads.
    if ".." in value or value.startswith("/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="downloads_dir must be a relative folder inside downloads",
        )
    return value


def _resolve_user_downloads_dir(current_user: User) -> Path:
    base_downloads = Path(settings.DOWNLOADS_DIR).resolve()
    user_subdir = _sanitize_downloads_subdir(current_user.downloads_subdir) or f"users/{current_user.id}"
    path = (base_downloads / user_subdir).resolve()
    # Дополнительная защита от path traversal.
    if base_downloads not in path.parents and path != base_downloads:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Resolved downloads path is outside downloads root",
        )
    path.mkdir(parents=True, exist_ok=True)
    return path


# ==================== Schemas ====================

class AddTrackRequest(BaseModel):
    url: str


class ImportPlaylistRequest(BaseModel):
    playlist_url: str
    create_playlist: bool = True
    is_album: bool = False


class PlayTrackRequest(BaseModel):
    track_id: int


class FavoriteRequest(BaseModel):
    is_favorite: bool


class CreatePlaylistRequest(BaseModel):
    name: str = Field(..., max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)
    is_public: bool = False
    track_ids: list[int] = Field(default_factory=list)


class UpdatePlaylistRequest(BaseModel):
    name: Optional[str] = Field(default=None, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)
    is_public: Optional[bool] = None


class AddPlaylistTrackRequest(BaseModel):
    track_id: int = Field(..., gt=0)


class ReorderPlaylistTracksRequest(BaseModel):
    track_ids: list[int] = Field(default_factory=list)


# ==================== Library Endpoints ====================

@router.get("/library")
async def get_library(
    skip: int = 0,
    limit: int = 100,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Получить библиотеку пользователя"""
    service = TrackService(db)
    library = service.get_user_library(current_user.id, skip=skip, limit=limit)
    return {"tracks": library, "total": len(library)}


@router.put("/library/{track_id}/favorite")
def update_favorite(
    track_id: int,
    request: FavoriteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_track = (
        db.query(UserTrack)
        .filter(UserTrack.user_id == current_user.id, UserTrack.track_id == track_id)
        .first()
    )
    if not user_track:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Track not found")

    changed = bool(user_track.is_favorite) != request.is_favorite
    user_track.is_favorite = request.is_favorite
    db.commit()
    return {"track_id": track_id, "is_favorite": user_track.is_favorite, "changed": changed}


@router.post("/library")
async def add_to_library(
    request: AddTrackRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Добавить трек в библиотеку"""
    service = TrackService(db)
    # Lightweight pre-ingestion validation for SoundCloud links
    url = (request.url or '').strip()
    if 'soundcloud.com' in url or url.startswith('scsearch') or url.isdigit():
        # get raw metadata (no download)
        raw = await soundcloud_client.get_raw_track_info(url)
        avail = classify_soundcloud_metadata(raw)
        if avail == AvailabilityStatus.RESTRICTED:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Track is protected or restricted by the source",
            )
    try:
        user_downloads_dir = str(_resolve_user_downloads_dir(current_user))
        track = await service.add_track_to_library(
            current_user.id,
            request.url,
            target_downloads_dir=user_downloads_dir,
        )
        return {
            "success": True,
            "track": {
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "duration": track.duration,
                "source": track.source,
                "source_page_url": track.source_page_url,
                "stream_url": track.stream_url,
                "thumbnail_url": track.thumbnail_url,
            }
        }
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to add track: {str(e)}"
        )


@router.post("/add-by-url")
async def add_to_library_legacy(
    request: AddTrackRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Legacy alias for frontend compatibility."""
    return await add_to_library(request=request, current_user=current_user, db=db)


@router.post("/library/upload")
async def upload_local_files(
    files: list[UploadFile] = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Загрузить локальные аудиофайлы в персональную папку пользователя."""
    downloads_dir = _resolve_user_downloads_dir(current_user)

    added_tracks = []

    for upload in files:
        if not upload.filename:
            continue

        original_name = Path(upload.filename).name
        suffix = Path(original_name).suffix
        if not suffix:
            guessed = mimetypes.guess_extension(upload.content_type or '')
            suffix = guessed or '.mp3'

        safe_stem = Path(original_name).stem.replace('/', '_').replace('\\', '_').replace('..', '_')
        stored_name = f"local_{uuid4().hex}_{safe_stem}{suffix}"
        stored_path = (downloads_dir / stored_name).resolve()

        contents = await upload.read()
        with open(stored_path, 'wb') as file_handle:
            file_handle.write(contents)

        track = Track(
            source=SourceEnum.LOCAL,
            source_track_id=uuid4().hex,
            source_page_url=f"local-upload://{original_name}",
            title=Path(original_name).stem or 'Local track',
            artist=current_user.username,
            duration=None,
            stream_url="pending://local-upload",
            stream_url_expires_at=datetime.utcnow() + timedelta(days=3650),
            thumbnail_url=None,
            bitrate=None,
            codec=suffix.lstrip('.') or 'mp3',
            local_file_path=str(stored_path),
            processing_status='processing',
            processing_progress=0,
        )
        db.add(track)
        db.flush()

        # Finalize via state machine: mark as successfully ingested
        try:
            from app.services.ingest_state import complete_success
            complete_success(track.id, str(stored_path), None, None)
            # Keep the current session in sync with the background finalization.
            # `complete_success()` writes from a separate session, but this route
            # still holds a stale `track` instance marked as `processing`. If we
            # leave it unchanged, the final `db.commit()` below can overwrite the
            # ready state back to processing.
            track.local_file_path = str(stored_path)
            track.processing_status = 'ready'
            track.processing_progress = 100
        except Exception:
            # fallback: do NOT set track.stream_url or processing_status here.
            # Instead try to create a TrackAsset marking the file as ready so
            # playability remains governed by TrackAsset.status == 'ready'.
            try:
                from app.database.models import TrackAsset
                db.add(TrackAsset(track_id=track.id, local_path=str(stored_path), status='ready'))
                track.local_file_path = str(stored_path)
                track.processing_status = 'ready'
                track.processing_progress = 100
                db.commit()
            except Exception:
                db.rollback()
                print(f"⚠️ [player] fallback complete_success failed for track {track.id}")

        user_track = UserTrack(user_id=current_user.id, track_id=track.id)
        db.add(user_track)
        added_tracks.append(track)

    db.commit()

    return {
        "success": True,
        "added": len(added_tracks),
        "tracks": [
            {
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "duration": track.duration,
                "stream_url": track.stream_url,
                "thumbnail_url": track.thumbnail_url,
                "local_file_path": track.local_file_path,
            }
            for track in added_tracks
        ],
    }


@router.delete("/library/{track_id}")
async def remove_from_library(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Удалить трек из библиотеки"""
    user_track = db.query(UserTrack).filter(
        UserTrack.user_id == current_user.id,
        UserTrack.track_id == track_id
    ).first()

    if not user_track:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Track not found in library"
        )

    override = db.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == current_user.id,
        UserTrackOverride.track_id == track_id,
    ).first()
    if override:
        db.delete(override)
    db.delete(user_track)
    db.commit()
    return {"success": True, "message": "Track removed from library"}


# ==================== Track Metadata / Cover / Redownload ====================

class UpdateTrackMetaRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    artist: Optional[str] = Field(default=None, max_length=200)
    album: Optional[str] = Field(default=None, max_length=200)
    genre: Optional[str] = Field(default=None, max_length=80)
    year: Optional[int] = Field(default=None, ge=1900, le=2100)


class SelectLyricsRequest(BaseModel):
    lrc: str = Field(..., max_length=MAX_LRC_SIZE)


def _ensure_user_owns_track(db: Session, user_id: int, track_id: int) -> Track:
    """Удостовериться, что трек есть в библиотеке пользователя.
    Возвращает Track, иначе бросает 404."""
    user_track = db.query(UserTrack).filter(
        UserTrack.user_id == user_id,
        UserTrack.track_id == track_id,
    ).first()
    if not user_track:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Track not found in your library",
        )
    track = db.query(Track).filter(Track.id == track_id).first()
    if not track:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Track not found"
        )
    return track


def _get_or_create_track_override(
    db: Session,
    user_id: int,
    track_id: int,
) -> UserTrackOverride:
    override = db.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == user_id,
        UserTrackOverride.track_id == track_id,
    ).first()
    if override is None:
        override = UserTrackOverride(user_id=user_id, track_id=track_id)
        db.add(override)
        db.flush()
    return override


def _effective_track_metadata(track: Track, override: UserTrackOverride) -> dict:
    return {
        "id": track.id,
        "title": override.title if override.title is not None else track.title,
        "artist": override.artist if override.artist is not None else track.artist,
        "album": override.album if override.album is not None else track.album,
        "genre": override.genre if override.genre is not None else track.genre,
        "year": override.year if override.year is not None else track.year,
        "thumbnail_url": override.cover_url or track.thumbnail_url,
    }


async def _fetch_lrclib_lyrics(
    track: Track,
) -> tuple[Optional[str], Optional[str], bool]:
    if not track.title or not track.artist:
        return None, None, False

    params = {
        "track_name": track.title,
        "artist_name": track.artist,
    }
    if track.album:
        params["album_name"] = track.album
    if track.duration is not None and 1 <= track.duration <= 3600:
        params["duration"] = str(round(track.duration))

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(
                LRCLIB_API_URL,
                params=params,
                headers={
                    "User-Agent": "Omni-Player/1.0 (https://github.com/lilyaka1/Omni-Player)",
                },
            )
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="LRCLIB is temporarily unavailable",
        ) from exc

    if response.status_code == status.HTTP_404_NOT_FOUND:
        return None, None, False
    if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
        retry_after = response.headers.get("Retry-After")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="LRCLIB rate limit reached; try again later",
            headers={"Retry-After": retry_after} if retry_after else None,
        )
    if not response.is_success:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LRCLIB request failed with status {response.status_code}",
        )

    try:
        result = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="LRCLIB returned an invalid response",
        ) from exc
    if not isinstance(result, dict):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="LRCLIB returned an invalid response",
        )

    raw_lrc = result.get("syncedLyrics")
    lrc_content = raw_lrc.strip() if isinstance(raw_lrc, str) else None
    if (
        not lrc_content
        or len(lrc_content.encode("utf-8")) > MAX_LRC_SIZE
        or not LRC_TIMESTAMP_PATTERN.search(lrc_content)
    ):
        lrc_content = None

    provider_id = result.get("id")
    provider_track_id = str(provider_id) if isinstance(provider_id, (int, str)) else None
    return lrc_content, provider_track_id, bool(result.get("instrumental"))


async def _search_lrclib_lyrics(query: str) -> list[dict]:
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(
                LRCLIB_SEARCH_API_URL,
                params={"q": query},
                headers={
                    "User-Agent": "Omni-Player/1.0 (https://github.com/lilyaka1/Omni-Player)",
                },
            )
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="LRCLIB is temporarily unavailable",
        ) from exc

    if response.status_code == status.HTTP_404_NOT_FOUND:
        return []
    if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
        retry_after = response.headers.get("Retry-After")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="LRCLIB rate limit reached; try again later",
            headers={"Retry-After": retry_after} if retry_after else None,
        )
    if not response.is_success:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LRCLIB search failed with status {response.status_code}",
        )

    try:
        results = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="LRCLIB returned an invalid response",
        ) from exc
    if not isinstance(results, list):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="LRCLIB returned an invalid response",
        )

    matches = []
    for result in results:
        if not isinstance(result, dict):
            continue
        lrc_content = result.get("syncedLyrics")
        if (
            not isinstance(lrc_content, str)
            or not lrc_content.strip()
            or len(lrc_content.encode("utf-8")) > MAX_LRC_SIZE
            or not LRC_TIMESTAMP_PATTERN.search(lrc_content)
        ):
            continue
        provider_id = result.get("id")
        matches.append({
            "id": str(provider_id) if isinstance(provider_id, (int, str)) else None,
            "trackName": result.get("trackName") or "",
            "artistName": result.get("artistName") or "",
            "albumName": result.get("albumName") or "",
            "duration": result.get("duration"),
            "syncedLyrics": lrc_content.strip(),
        })
        if len(matches) == 10:
            break
    return matches


@router.patch("/library/{track_id}")
async def update_track_metadata(
    track_id: int,
    payload: UpdateTrackMetaRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Редактирование метаданных трека только в библиотеке текущего пользователя."""
    track = _ensure_user_owns_track(db, current_user.id, track_id)
    override = _get_or_create_track_override(db, current_user.id, track_id)

    data = payload.model_dump(exclude_unset=True)
    for k, v in data.items():
        if isinstance(v, str):
            v = v.strip() or None
        setattr(override, k, v)
    db.commit()
    db.refresh(override)
    return {
        "success": True,
        "track": _effective_track_metadata(track, override),
    }


@router.post("/library/{track_id}/cover")
async def upload_track_cover(
    track_id: int,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Загрузить личную обложку трека в библиотеку пользователя."""
    track = _ensure_user_owns_track(db, current_user.id, track_id)

    suffix = Path(file.filename or "").suffix.lower() or ".jpg"
    if suffix not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported image type: {suffix}",
        )

    contents = await file.read()
    if not contents:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Empty file"
        )
    if len(contents) > 5 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image too large (max 5 MB)",
        )

    covers_dir = COVERS_DIR / f"user_{current_user.id}"
    covers_dir.mkdir(parents=True, exist_ok=True)

    fname = f"track_{track.id}_{uuid4().hex}{suffix}"
    out = covers_dir / fname
    with open(out, "wb") as f:
        f.write(contents)

    public_url = f"/static/uploads/covers/user_{current_user.id}/{fname}"
    override = _get_or_create_track_override(db, current_user.id, track_id)
    override.cover_url = public_url
    db.commit()

    return {"success": True, "cover_url": public_url}


@router.get("/library/{track_id}/lyrics")
async def get_track_lyrics(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Вернуть личный LRC или найти и закэшировать общий текст в LRCLIB."""
    track = _ensure_user_owns_track(db, current_user.id, track_id)
    override = db.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == current_user.id,
        UserTrackOverride.track_id == track_id,
    ).first()
    if override and override.lrc_content:
        return {
            "lrc": override.lrc_content,
            "source": "personal",
            "instrumental": False,
        }

    cached = db.query(TrackLyrics).filter(TrackLyrics.track_id == track_id).first()
    now = datetime.utcnow()
    if cached and (cached.lrc_content or cached.is_instrumental):
        return {
            "lrc": cached.lrc_content,
            "source": cached.provider,
            "instrumental": cached.is_instrumental,
        }
    if cached and cached.retry_after and cached.retry_after > now:
        return {
            "lrc": None,
            "source": cached.provider,
            "instrumental": False,
        }
    if not track.title or not track.artist:
        return {"lrc": None, "source": None, "instrumental": False}

    lrc_content, provider_track_id, is_instrumental = await _fetch_lrclib_lyrics(track)
    if cached is None:
        cached = TrackLyrics(track_id=track_id)
        db.add(cached)
    cached.provider = "lrclib"
    cached.provider_track_id = provider_track_id
    cached.lrc_content = lrc_content
    cached.is_instrumental = is_instrumental
    cached.checked_at = now
    cached.retry_after = (
        now + LRCLIB_NEGATIVE_CACHE_TTL
        if not lrc_content and not is_instrumental
        else None
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        cached = db.query(TrackLyrics).filter(TrackLyrics.track_id == track_id).first()
        if cached is None:
            raise

    return {
        "lrc": cached.lrc_content,
        "source": cached.provider,
        "instrumental": cached.is_instrumental,
    }


@router.get("/library/{track_id}/lyrics/search")
async def search_track_lyrics(
    track_id: int,
    q: str = Query(..., min_length=1, max_length=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_user_owns_track(db, current_user.id, track_id)
    query = q.strip()
    if not query:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Search query must not be empty",
        )
    return {"results": await _search_lrclib_lyrics(query)}


@router.post("/library/{track_id}/lyrics/search/select")
async def select_track_lyrics(
    track_id: int,
    payload: SelectLyricsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _ensure_user_owns_track(db, current_user.id, track_id)
    lrc_content = payload.lrc.strip()
    if (
        not lrc_content
        or len(lrc_content.encode("utf-8")) > MAX_LRC_SIZE
        or not LRC_TIMESTAMP_PATTERN.search(lrc_content)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Selected lyrics must contain timestamped lines and be no larger than 1 MB",
        )

    override = _get_or_create_track_override(db, current_user.id, track_id)
    override.lrc_content = lrc_content
    db.commit()
    return {"success": True, "lrc": lrc_content, "source": "personal"}


@router.put("/library/{track_id}/lyrics")
async def upload_track_lyrics(
    track_id: int,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Сохранить пользовательский LRC-текст для трека из своей библиотеки."""
    _ensure_user_owns_track(db, current_user.id, track_id)
    if Path(file.filename or "").suffix.lower() != ".lrc":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LRC file must have a .lrc extension",
        )

    contents = await file.read(MAX_LRC_SIZE + 1)
    if len(contents) > MAX_LRC_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="LRC file too large (max 1 MB)",
        )
    try:
        lrc_content = contents.decode("utf-8-sig").strip()
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LRC file must use UTF-8 encoding",
        ) from exc
    if not lrc_content or not LRC_TIMESTAMP_PATTERN.search(lrc_content):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LRC file must contain at least one timestamped lyric line",
        )

    override = _get_or_create_track_override(db, current_user.id, track_id)
    override.lrc_content = lrc_content
    db.commit()
    return {"success": True, "lrc": lrc_content}


@router.delete("/library/{track_id}/lyrics")
async def delete_track_lyrics(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Удалить LRC-текст только из библиотеки текущего пользователя."""
    _ensure_user_owns_track(db, current_user.id, track_id)
    override = db.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == current_user.id,
        UserTrackOverride.track_id == track_id,
    ).first()
    if override:
        override.lrc_content = None
        if not any((override.title, override.artist, override.album, override.genre, override.year, override.cover_url)):
            db.delete(override)
        db.commit()
    return {"success": True}


@router.post("/library/{track_id}/redownload")
async def redownload_track(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Повторно скачать аудио файл трека (если у трека есть source_page_url)."""
    track = _ensure_user_owns_track(db, current_user.id, track_id)

    if not track.source_page_url or track.source_page_url.startswith("local-upload://"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This track cannot be redownloaded (no source URL)",
        )

    service = TrackService(db)
    try:
        info = await service._extract_metadata(track.source_page_url)
        dl_res = await service._download_audio(track.source_page_url, info or {})
        if isinstance(dl_res, dict):
            local_path = dl_res.get('local_path')
        else:
            local_path = dl_res
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Redownload failed: {e}",
        )

    if not local_path or not os.path.exists(local_path):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Download did not produce a file",
        )

    track.local_file_path = local_path
    # Do NOT set track.stream_url here — playability must be determined by
    # TrackAsset.status == 'ready'. Try to finalize ingestion via complete_success.
    try:
        from app.services.ingest_state import complete_success
        complete_success(track.id, local_path, None, None)
    except Exception:
        # Fallback: persist local path only, do not expose a playable stream_url.
        db.commit()
        db.refresh(track)
        print(f"⚠️ [player] complete_success failed for redownload track {track.id}")
    return {
        "success": True,
        "track_id": track.id,
        "local_file_path": track.local_file_path,
        "stream_url": track.stream_url,
    }


# ==================== Track Endpoints ====================

@router.post("/tracks/play")
async def play_track(
    request: PlayTrackRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Увеличить счётчик воспроизведений"""
    service = TrackService(db)
    service.increment_play_count(current_user.id, request.track_id)
    return {"success": True}


# ==================== Playlist Endpoints ====================

def _serialize_playlist(playlist: Playlist, owner: Optional[User] = None) -> dict:
    return {
        "id": playlist.id,
        "owner_id": playlist.owner_id,
        "owner_name": (owner.display_name or owner.username) if owner else None,
        "name": playlist.name,
        "description": playlist.description,
        "thumbnail": playlist.thumbnail,
        "is_album": playlist.is_album,
        "track_count": playlist.track_count or 0,
        "total_duration": playlist.total_duration or 0,
        "is_public": playlist.is_public,
    }


def _get_owned_playlist(db: Session, playlist_id: int, user_id: int) -> Playlist:
    playlist = db.query(Playlist).filter(Playlist.id == playlist_id).first()
    if not playlist:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Playlist not found")
    if playlist.owner_id != user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to modify this playlist")
    return playlist


@router.get("/playlists")
def list_my_playlists(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlists = (
        db.query(Playlist)
        .filter(Playlist.owner_id == current_user.id)
        .order_by(Playlist.updated_at.desc(), Playlist.id.desc())
        .all()
    )
    return {"items": [_serialize_playlist(playlist, current_user) for playlist in playlists]}


@router.get("/playlists/public")
def list_public_playlists(
    db: Session = Depends(get_db),
):
    playlists = (
        db.query(Playlist, User)
        .join(User, User.id == Playlist.owner_id)
        .filter(Playlist.is_public.is_(True))
        .order_by(
            Playlist.track_count.desc(),
            Playlist.updated_at.desc(),
            Playlist.id.desc(),
        )
        .all()
    )
    return {
        "items": [
            {
                **_serialize_playlist(playlist, owner),
            }
            for playlist, owner in playlists
        ]
    }


@router.get("/playlists/public/{playlist_id}/tracks")
def list_public_playlist_tracks(
    playlist_id: int,
    current_user: Optional[User] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    playlist = db.query(Playlist).filter(
        Playlist.id == playlist_id,
        Playlist.is_public.is_(True),
    ).first()
    if not playlist:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Playlist not found")

    entries_query = (
        db.query(PlaylistTrack, Track, UserTrack)
        .join(Track, Track.id == PlaylistTrack.track_id)
        .outerjoin(
            UserTrack,
            (UserTrack.track_id == Track.id)
            & (
                UserTrack.user_id == current_user.id
                if current_user
                else UserTrack.user_id.is_(None)
            ),
        )
        .filter(PlaylistTrack.playlist_id == playlist.id)
        .order_by(PlaylistTrack.order, PlaylistTrack.id)
    )
    entries = entries_query.all()
    owner = db.query(User).filter(User.id == playlist.owner_id).first()
    return {
        "playlist": {
            **_serialize_playlist(playlist, owner),
        },
        "tracks": [
            {
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "album": track.album,
                "duration": track.duration,
                "genre": track.genre,
                "year": track.year,
                "thumbnail": track.thumbnail_url,
                "processing_status": track.processing_status,
                "in_library": user_track is not None,
                "playable": bool(
                    user_track
                    and track.processing_status == "ready"
                    and (track.local_file_path or track.stream_url)
                ),
            }
            for _, track, user_track in entries
        ],
    }


@router.post("/playlists", status_code=status.HTTP_201_CREATED)
def create_playlist(
    request: CreatePlaylistRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Playlist name is required")
    existing = db.query(Playlist).filter(Playlist.owner_id == current_user.id).all()
    if any(playlist.name.strip().casefold() == name.casefold() for playlist in existing):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Playlist with this name already exists")

    track_ids = request.track_ids
    if len(set(track_ids)) != len(track_ids):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Track IDs must be unique",
        )

    selected_tracks = []
    if track_ids:
        selected_tracks = (
            db.query(Track)
            .join(UserTrack, UserTrack.track_id == Track.id)
            .filter(
                UserTrack.user_id == current_user.id,
                Track.id.in_(track_ids),
            )
            .all()
        )
        if len(selected_tracks) != len(track_ids):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="One or more tracks were not found in your library",
            )
    tracks_by_id = {track.id: track for track in selected_tracks}

    playlist = Playlist(
        owner_id=current_user.id,
        name=name,
        description=request.description.strip() if request.description else None,
        is_public=request.is_public,
        track_count=len(track_ids),
        total_duration=sum((tracks_by_id[track_id].duration or 0) for track_id in track_ids),
    )
    db.add(playlist)
    db.flush()
    db.add_all([
        PlaylistTrack(playlist_id=playlist.id, track_id=track_id, order=order)
        for order, track_id in enumerate(track_ids)
    ])
    db.commit()
    db.refresh(playlist)
    return _serialize_playlist(playlist, current_user)


@router.post("/playlists/{playlist_id}/cover")
async def upload_playlist_cover(
    playlist_id: int,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported image type: {suffix or 'unknown'}",
        )

    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty file")
    if len(contents) > 5 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image too large (max 5 MB)",
        )

    covers_dir = COVERS_DIR / f"user_{current_user.id}"
    covers_dir.mkdir(parents=True, exist_ok=True)
    filename = f"playlist_{playlist.id}_{uuid4().hex}{suffix}"
    cover_path = covers_dir / filename
    cover_path.write_bytes(contents)

    playlist.thumbnail = f"/static/uploads/covers/user_{current_user.id}/{filename}"
    db.commit()
    db.refresh(playlist)
    return {
        "success": True,
        "cover_url": playlist.thumbnail,
        "playlist": _serialize_playlist(playlist, current_user),
    }


@router.delete("/playlists/{playlist_id}/cover")
def delete_playlist_cover(
    playlist_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    playlist.thumbnail = None
    db.commit()
    db.refresh(playlist)
    return {
        "success": True,
        "playlist": _serialize_playlist(playlist, current_user),
    }


@router.patch("/playlists/{playlist_id}")
def update_playlist(
    playlist_id: int,
    request: UpdatePlaylistRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    if request.name is not None:
        name = request.name.strip()
        if not name:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Playlist name is required")
        existing = db.query(Playlist).filter(
            Playlist.owner_id == current_user.id,
            Playlist.id != playlist_id,
        ).all()
        if any(item.name.strip().casefold() == name.casefold() for item in existing):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Playlist with this name already exists")
        playlist.name = name
    if request.description is not None:
        playlist.description = request.description.strip()
    if request.is_public is not None:
        playlist.is_public = request.is_public

    db.commit()
    db.refresh(playlist)
    return _serialize_playlist(playlist, current_user)


@router.delete("/playlists/{playlist_id}")
def delete_playlist(
    playlist_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    db.query(PlaylistTrack).filter(PlaylistTrack.playlist_id == playlist.id).delete(
        synchronize_session=False
    )
    db.delete(playlist)
    db.commit()
    return {"success": True}


@router.get("/playlists/{playlist_id}/tracks")
def list_playlist_tracks(
    playlist_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    entries = (
        db.query(PlaylistTrack, Track, UserTrack)
        .join(Track, Track.id == PlaylistTrack.track_id)
        .outerjoin(
            UserTrack,
            (UserTrack.track_id == Track.id) & (UserTrack.user_id == current_user.id),
        )
        .filter(PlaylistTrack.playlist_id == playlist.id)
        .order_by(PlaylistTrack.order, PlaylistTrack.id)
        .all()
    )
    return {
        "playlist": _serialize_playlist(playlist, current_user),
        "tracks": [
            {
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "album": track.album,
                "duration": track.duration,
                "genre": track.genre,
                "year": track.year,
                "thumbnail": track.thumbnail_url,
                "source": track.source,
                "stream_url": track.stream_url,
                "local_file_path": track.local_file_path,
                "processing_status": track.processing_status,
                "in_library": user_track is not None,
            }
            for _, track, user_track in entries
        ],
    }


@router.post("/playlists/{playlist_id}/tracks", status_code=status.HTTP_201_CREATED)
def add_playlist_track(
    playlist_id: int,
    request: AddPlaylistTrackRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    track = db.query(Track).filter(Track.id == request.track_id).first()
    if not track:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Track not found")
    in_library = db.query(UserTrack).filter(
        UserTrack.user_id == current_user.id,
        UserTrack.track_id == track.id,
    ).first()
    if not in_library:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Track not found in your library",
        )

    existing = db.query(PlaylistTrack).filter(
        PlaylistTrack.playlist_id == playlist.id,
        PlaylistTrack.track_id == track.id,
    ).first()
    if existing:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Track already exists in playlist")

    last_order = db.query(PlaylistTrack.order).filter(
        PlaylistTrack.playlist_id == playlist.id
    ).order_by(PlaylistTrack.order.desc()).first()
    order = (last_order[0] if last_order and last_order[0] is not None else -1) + 1
    db.add(PlaylistTrack(playlist_id=playlist.id, track_id=track.id, order=order))
    playlist.track_count = (playlist.track_count or 0) + 1
    playlist.total_duration = (playlist.total_duration or 0) + (track.duration or 0)
    db.commit()
    db.refresh(playlist)
    return _serialize_playlist(playlist, current_user)


@router.put("/playlists/{playlist_id}/tracks/order")
def reorder_playlist_tracks(
    playlist_id: int,
    request: ReorderPlaylistTracksRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    requested_ids = request.track_ids
    if len(set(requested_ids)) != len(requested_ids):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Track IDs must be unique",
        )

    entries = db.query(PlaylistTrack).filter(
        PlaylistTrack.playlist_id == playlist.id
    ).all()
    if set(requested_ids) != {entry.track_id for entry in entries}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Track IDs must match the tracks in this playlist",
        )

    entries_by_track_id = {entry.track_id: entry for entry in entries}
    for order, track_id in enumerate(requested_ids):
        entries_by_track_id[track_id].order = order
    playlist.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(playlist)
    return _serialize_playlist(playlist, current_user)


@router.delete("/playlists/{playlist_id}/tracks/{track_id}")
def remove_playlist_track(
    playlist_id: int,
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    playlist = _get_owned_playlist(db, playlist_id, current_user.id)
    entry = db.query(PlaylistTrack).filter(
        PlaylistTrack.playlist_id == playlist.id,
        PlaylistTrack.track_id == track_id,
    ).first()
    if not entry:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Track not found in playlist")
    track = db.query(Track).filter(Track.id == track_id).first()
    db.delete(entry)
    playlist.track_count = max(0, (playlist.track_count or 0) - 1)
    playlist.total_duration = max(
        0,
        (playlist.total_duration or 0) - ((track.duration if track else 0) or 0),
    )
    db.commit()
    db.refresh(playlist)
    return _serialize_playlist(playlist, current_user)


@router.post("/playlists/import")
async def import_playlist(
    request: ImportPlaylistRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Импортировать плейлист"""
    service = TrackService(db)
    try:
        result = await service.import_playlist(
            request.playlist_url,
            current_user.id,
            create_playlist=request.create_playlist,
            is_album=request.is_album
        )
        return result
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to import playlist: {str(e)}"
        )


# ==================== Local Files ====================

@router.get("/audio/{track_id}")
async def get_audio_file(
    track_id: int,
    token: Optional[str] = Query(default=None),
    authorization: Optional[str] = Header(default=None),
    request: Request = None,
    db: Session = Depends(get_db)
):
    """Раздать локальный аудиофайл"""
    current_user = None

    bearer = authorization.split(" ")[-1] if authorization else None
    raw_token = bearer or token
    if raw_token:
        user_identifier = decode_token(raw_token)
        if user_identifier:
            if str(user_identifier).isdigit():
                current_user = db.query(User).filter(User.id == int(user_identifier)).first()
            if not current_user:
                current_user = db.query(User).filter(
                    (User.email == user_identifier) | (User.username == user_identifier)
                ).first()

    if not current_user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
        )

    # Проверить что трек в библиотеке пользователя
    user_track = db.query(UserTrack).filter(
        UserTrack.user_id == current_user.id,
        UserTrack.track_id == track_id
    ).first()
    
    if not user_track:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Track not found in your library"
        )
    
    track = db.query(Track).filter(Track.id == track_id).first()

    if not track:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Track not found"
        )

    local_path = track.local_file_path
    # Поддерживаем старые относительные пути вида downloads/file.mp3.
    if local_path and not os.path.isabs(local_path):
        candidate = os.path.join("/app", local_path)
        if os.path.exists(candidate):
            local_path = candidate

    # Enforce status: only ready tracks with local file may be streamed
    if track.processing_status != 'ready':
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Track not ready for streaming: {track.processing_status}"
        )

    # Приоритет: локальный файл (чтобы не зависеть от протухших CDN ссылок)
    if local_path and os.path.exists(local_path):
        # Локальный файл есть — отдаём его напрямую
        pass
    elif track.stream_url:
        # Локального файла нет — fallback на внешний stream_url
        stream_url = str(track.stream_url)
        if stream_url.startswith("http://") or stream_url.startswith("https://"):
            # Проверяем не протухла ли ссылка
            if track.stream_url_expires_at and track.stream_url_expires_at > datetime.utcnow():
                return RedirectResponse(url=stream_url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)
            else:
                # Ссылка протухла — пробуем обновить
                try:
                    svc = TrackService(db)
                    info = await svc._extract_metadata(track.source_page_url)
                    new_url = info.get('url')
                    if new_url:
                        track.stream_url = new_url
                        track.stream_url_expires_at = datetime.utcnow() + timedelta(hours=24)
                        db.commit()
                        return RedirectResponse(url=new_url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)
                except Exception:
                    pass

    if not local_path or not os.path.exists(local_path):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Audio file does not exist on disk"
        )

    # ── Быстрая валидация ffmpeg ──
    try:
        from app.room.ffmpeg import validate_audio_file
        v = validate_audio_file(local_path, timeout=8)
        if not v.get("ok"):
            print(f"⚠️ [get_audio_file] track={track_id}: audio broken — {v.get('error')}")
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Audio file is corrupted or unreadable: {v.get('error', 'unknown error')}"
            )
        print(f"✅ [get_audio_file] track={track_id}: valid ({v.get('duration', '?')}s {v.get('codec')})")
    except HTTPException:
        raise
    except Exception as e:
        print(f"⚠️ [get_audio_file] validation error: {e}")
        # Не блокируем отдачу, если валидация не сработала

    file_size = os.path.getsize(local_path)
    media_type, _ = mimetypes.guess_type(local_path)
    media_type = media_type or "audio/mpeg"

    def file_chunk_generator(path: str, start: int, end: int):
        with open(path, "rb") as file_handle:
            file_handle.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = file_handle.read(min(CHUNK_SIZE, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    range_header = request.headers.get("range") if request else None
    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
    }

    if range_header and range_header.startswith("bytes="):
        range_value = range_header.replace("bytes=", "", 1).strip()
        start_str, end_str = (range_value.split("-", 1) + [""])[:2]

        try:
            start = int(start_str) if start_str else 0
            end = int(end_str) if end_str else file_size - 1
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
                detail="Invalid range header",
            )

        if start >= file_size or start < 0:
            raise HTTPException(
                status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
                detail="Range start out of bounds",
                headers={"Content-Range": f"bytes */{file_size}"},
            )

        end = min(end, file_size - 1)
        content_length = end - start + 1

        headers = {
            **base_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(content_length),
        }

        return StreamingResponse(
            file_chunk_generator(local_path, start, end),
            status_code=status.HTTP_206_PARTIAL_CONTENT,
            media_type=media_type,
            headers=headers,
        )
    
    return FileResponse(
        local_path,
        media_type=media_type,
        headers=base_headers,
    )


# ==================== Settings ====================

class UpdateSettingsRequest(BaseModel):
    downloads_dir: Optional[str] = None


@router.get("/settings")
async def get_settings_endpoint(
    current_user: User = Depends(get_current_user)
):
    """Получить настройки загрузок текущего пользователя."""
    path = _resolve_user_downloads_dir(current_user)
    return {
        "downloads_dir": _sanitize_downloads_subdir(current_user.downloads_subdir) or f"users/{current_user.id}",
        "downloads_path": str(path),
    }


@router.post("/settings")
async def update_settings_endpoint(
    request: UpdateSettingsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Обновить пользовательскую подпапку загрузок (внутри settings.DOWNLOADS_DIR)."""
    normalized = _sanitize_downloads_subdir(request.downloads_dir)
    if normalized is None:
        normalized = f"users/{current_user.id}"

    user = db.query(User).filter(User.id == current_user.id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    user.downloads_subdir = normalized
    db.add(user)
    db.commit()
    db.refresh(user)

    resolved = _resolve_user_downloads_dir(user)
    
    return {
        "success": True,
        "downloads_dir": normalized,
        "downloads_path": str(resolved),
    }


# ==================== Search ====================

@router.get("/search")
async def search_tracks(
    q: str = Query(..., min_length=1, alias="q"),
    source: str = Query("youtube"),
    providers: Optional[str] = Query(None),
    limit: int = Query(20, ge=1, le=50),
    current_user: User = Depends(get_current_user),
):
    """Совместимый endpoint поиска треков для фронтенда (/api/player/search?q=...&source=...)."""
    try:
        source_normalized = (source or "youtube").strip().lower()
        if providers:
            selected = [p.strip().lower() for p in providers.split(',') if p.strip()]
            grouped = await tracks_service.search_all(q, selected, limit=limit)
            return {"results": [track for values in grouped.values() for track in values], "providers": grouped, "errors": {}}
        if source_normalized == "soundcloud":
            tracks = await tracks_service.search_soundcloud(q, limit=limit)
        elif source_normalized == "deezer":
            tracks = await tracks_service.search_deezer(q, limit=limit)
        elif source_normalized == "spotify":
            tracks = await tracks_service.search_spotify(q, limit=limit)
        elif source_normalized == "youtube":
            tracks = await tracks_service.search_youtube(q, limit=limit)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported source. Use 'deezer', 'spotify', 'youtube', or 'soundcloud'.",
            )
        return {"results": tracks, "tracks": tracks}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Search failed: {str(e)}",
        )

@router.get("/search/soundcloud")
async def search_soundcloud_tracks(
    query: str,
    limit: int = 10,
    current_user: User = Depends(get_current_user),
):
    """Поиск треков на SoundCloud"""
    try:
        tracks = await tracks_service.search_soundcloud(query, limit=limit)
        return {"tracks": tracks}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Search failed: {str(e)}",
        )


@router.get("/search/youtube")
async def search_youtube_tracks(
    query: str,
    limit: int = 10,
    current_user: User = Depends(get_current_user),
):
    """Поиск треков на YouTube"""
    try:
        tracks = await tracks_service.search_youtube(query, limit=limit)
        return {"tracks": tracks}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Search failed: {str(e)}",
        )


@router.get("/search/deezer")
async def search_deezer_tracks(
    query: str,
    limit: int = 10,
    current_user: User = Depends(get_current_user),
):
    """Поиск треков в публичном каталоге Deezer."""
    try:
        tracks = await tracks_service.search_deezer(query, limit=limit)
        return {"tracks": tracks}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Search failed: {str(e)}",
        )


@router.get("/tracks/{track_id}")
async def get_track_detail(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Return track detail including processing status/progress."""
    # Ensure ownership
    user_track = db.query(UserTrack).filter(
        UserTrack.user_id == current_user.id,
        UserTrack.track_id == track_id
    ).first()
    if not user_track:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Track not found in your library")

    track = db.query(Track).filter(Track.id == track_id).first()
    if not track:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Track not found")

    return {
        "id": track.id,
        "title": track.title,
        "artist": track.artist,
        "duration": track.duration,
        "stream_url": track.stream_url,
        "thumbnail_url": track.thumbnail_url,
        "local_file_path": track.local_file_path,
        "processing_status": track.processing_status,
        "processing_progress": track.processing_progress,
    }


# ==================== Audio Validation ====================

@router.post("/validate/{track_id}")
async def validate_track_audio(
    track_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Проверить аудиофайл трека на валидность (ffprobe).

    Фронтенд вызывает после загрузки local-файла или перед добавлением в очередь.
    """
    track = db.query(Track).filter(Track.id == track_id).first()
    if not track:
        raise HTTPException(status_code=404, detail="Track not found")

    # Допускаем проверку по library ownership или по source
    if track.source != SourceEnum.LOCAL and not track.local_file_path:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Track has no local file to validate",
        )

    path = track.local_file_path
    if not path or not os.path.exists(path):
        return {
            "ok": False,
            "track_id": track_id,
            "error": "file_not_found",
            "is_broken": True,
        }

    try:
        from app.room.ffmpeg import validate_audio_file
        result = validate_audio_file(path, timeout=15)
        return {
            "ok": result.get("ok", False),
            "track_id": track_id,
            "duration": result.get("duration"),
            "codec": result.get("codec"),
            "bitrate": result.get("bitrate"),
            "error": result.get("error"),
            "is_broken": result.get("is_broken", False),
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Validation failed: {e}")
