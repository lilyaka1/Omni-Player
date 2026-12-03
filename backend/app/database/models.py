"""
ORM-модели проекта Omni Player.

Источник правды — БД `omni_local.db` (singular table names: room, room_track, track, user…).
Любые расхождения с этой схемой считать ошибкой.
"""
import enum
from datetime import datetime

from sqlalchemy import (
    Boolean, Column, DateTime, Enum as SAEnum, Float, ForeignKey, Integer,
    String, Text,
)
from sqlalchemy.orm import declarative_base, relationship

Base = declarative_base()


class UserRole(str, enum.Enum):
    ADMIN = "admin"
    USER = "user"
    DJ = "dj"


class SourceEnum(str, enum.Enum):
    SOUNDCLOUD = "soundcloud"
    YOUTUBE = "youtube"
    DEEZER = "deezer"
    LOCAL = "local"


# ──────────────────────────────────────────────────────────────────────────────
#  User / Room (singular)
# ──────────────────────────────────────────────────────────────────────────────

class User(Base):
    __tablename__ = "user"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, unique=True, index=True)
    username = Column(String, unique=True, index=True)
    password_hash = Column(String)
    role = Column(String(5), default=UserRole.USER.value)
    is_blocked = Column(Boolean, default=False)
    can_create_rooms = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    # Profile fields
    display_name = Column(String, nullable=True)
    avatar_url = Column(String, nullable=True)
    bio = Column(Text, nullable=True)
    location = Column(String, nullable=True)
    website = Column(String, nullable=True)
    downloads_subdir = Column(String, nullable=True)


class Room(Base):
    __tablename__ = "room"

    id = Column(Integer, primary_key=True, index=True)
    creator_id = Column(Integer, ForeignKey("user.id"))
    name = Column(String, index=True)
    description = Column(String)
    is_active = Column(Boolean, default=True)

    cover_url = Column(String, nullable=True)
    genre = Column(String, nullable=True)
    room_type = Column(String, default="public")
    password_hash = Column(String, nullable=True)  # Для приватных комнат с паролем
    max_users = Column(Integer, default=50)

    # Playback state
    now_playing_track_id = Column(
        Integer,
        ForeignKey("room_track.id", ondelete="SET NULL"),
        nullable=True,
    )
    playback_started_at = Column(DateTime)
    is_playing = Column(Boolean, default=False)
    queue_mode = Column(String, default="normal")  # normal | loop | shuffle
    queue_version = Column(Integer, default=0, nullable=False)  # optimistic concurrency

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, onupdate=datetime.utcnow)


class PlaybackSession(Base):
    __tablename__ = "playback_session"

    id = Column(Integer, primary_key=True, index=True)
    room_id = Column(Integer, ForeignKey("room.id"), nullable=False, unique=True)
    current_queue_item_id = Column(Integer, ForeignKey("room_track.id"), nullable=True)
    playback_state = Column(String(32), default="idle")  # idle | playing | stalled | recovering | failed | stopped
    started_at = Column(DateTime, nullable=True)
    expected_end_at = Column(DateTime, nullable=True)
    playback_position = Column(Float, default=0.0)
    generation = Column(Integer, default=0, nullable=False)
    updated_at = Column(DateTime, onupdate=datetime.utcnow)
    retry_count = Column(Integer, default=0, nullable=False)
    last_error_at = Column(DateTime, nullable=True)


class MediaAsset(Base):
    __tablename__ = "media_asset"

    id = Column(Integer, primary_key=True, index=True)
    storage_path = Column(String, nullable=False)
    size = Column(Integer, nullable=True)
    mime = Column(String, nullable=True)
    canonical_key = Column(String, index=True, nullable=True)
    fingerprint_meta = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    # reverse relation to Track (a single asset can be referenced by multiple tracks)
    tracks = relationship("Track", back_populates="media_asset")


class RoomTrack(Base):
    __tablename__ = "room_track"

    id = Column(Integer, primary_key=True, index=True)
    room_id = Column(Integer, ForeignKey("room.id"))

    # Источник
    source = Column(String(10))
    source_track_id = Column(String)

    # Метаданные
    title = Column(String)
    artist = Column(String)
    duration = Column(Float)
    stream_url = Column(String)  # ⚠️ теперь сюда пишется ЛОКАЛЬНЫЙ путь к mp3,
                                  # либо http URL для legacy-данных
    thumbnail = Column(String)
    genre = Column(String)

    order = Column("order", Integer)
    added_by_id = Column(Integer, ForeignKey("user.id"))
    # Playback queue state for this queue item — separate from asset status
    # Possible values: waiting_download | ready | playing | played | skipped | failed
    queue_state = Column(String(20), default="ready")
    created_at = Column(DateTime, default=datetime.utcnow)


class Track(Base):
    """Глобальный каталог треков (используется TrackService / library)."""
    __tablename__ = "track"

    id = Column(Integer, primary_key=True, index=True)
    source = Column(String(10), nullable=False)
    source_track_id = Column(String, nullable=False)
    source_page_url = Column(String, nullable=False)

    title = Column(String, nullable=False)
    artist = Column(String)
    album = Column(String)
    duration = Column(Float)
    genre = Column(String)
    year = Column(Integer)

    stream_url = Column(String, nullable=False)
    stream_url_expires_at = Column(DateTime, nullable=False)
    thumbnail_url = Column(String)
    bitrate = Column(Integer)
    codec = Column(String)
    local_file_path = Column(String)
    # canonical key for deduplication (e.g. sha256 or fingerprint)
    canonical_key = Column(String, index=True, nullable=True)
    # Personal-mode processing status: processing | ready | failed
    processing_status = Column(String(16), default="ready")
    processing_progress = Column(Integer, nullable=True)
    # Ingestion reliability fields
    ingest_locked = Column(Boolean, default=False, nullable=False)
    ingest_attempts = Column(Integer, default=0, nullable=False)
    ingest_started_at = Column(DateTime, nullable=True)

    # Link to stored physical asset (optional)
    media_asset_id = Column(Integer, ForeignKey("media_asset.id"), nullable=True)
    media_asset = relationship("MediaAsset", back_populates="tracks")

    total_plays = Column(Integer, default=0)
    unique_listeners = Column(Integer, default=0)

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, onupdate=datetime.utcnow)


class TrackLyrics(Base):
    """Shared provider lyrics cached for a track; user edits live in UserTrackOverride."""
    __tablename__ = "track_lyrics"

    track_id = Column(Integer, ForeignKey("track.id", ondelete="CASCADE"), primary_key=True)
    provider = Column(String(32), nullable=False, default="lrclib")
    provider_track_id = Column(String(128), nullable=True)
    lrc_content = Column(Text, nullable=True)
    is_instrumental = Column(Boolean, default=False, nullable=False)
    checked_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    retry_after = Column(DateTime, nullable=True)


class TrackAsset(Base):
    __tablename__ = "track_asset"

    id = Column(Integer, primary_key=True, index=True)
    track_id = Column(Integer, ForeignKey("track.id"), nullable=False)
    source_type = Column(String(20), nullable=True)  # local | remote | s3 | proxy
    local_path = Column(String, nullable=True)
    mime = Column(String, nullable=True)
    duration = Column(Float, nullable=True)
    status = Column(String(16), default="pending")  # pending | downloading | ready | failed
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, onupdate=datetime.utcnow)


class UserRoom(Base):
    __tablename__ = "user_room"

    user_id = Column(Integer, ForeignKey("user.id"), primary_key=True)
    room_id = Column(Integer, ForeignKey("room.id"), primary_key=True)
    role = Column(String(5), default="user")
    is_banned = Column(Boolean, default=False)
    joined_at = Column(DateTime, default=datetime.utcnow)


class Message(Base):
    __tablename__ = "message"

    id = Column(Integer, primary_key=True, index=True)
    room_id = Column(Integer, ForeignKey("room.id"))
    user_id = Column(Integer, ForeignKey("user.id"))
    content = Column(String)
    created_at = Column(DateTime, default=datetime.utcnow)


class UserTrack(Base):
    __tablename__ = "user_track"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("user.id"), nullable=False)
    track_id = Column(Integer, ForeignKey("track.id"), nullable=False)
    added_at = Column(DateTime, default=datetime.utcnow)
    is_favorite = Column(Boolean, default=False)
    play_count = Column(Integer, default=0)
    last_played_at = Column(DateTime)
    user_rating = Column(Integer)
    user_notes = Column(String)


class UserTrackOverride(Base):
    """Per-user metadata and lyrics for a track in that user's library."""
    __tablename__ = "user_track_override"

    user_id = Column(Integer, ForeignKey("user.id", ondelete="CASCADE"), primary_key=True)
    track_id = Column(Integer, ForeignKey("track.id", ondelete="CASCADE"), primary_key=True)
    title = Column(String(200), nullable=True)
    artist = Column(String(200), nullable=True)
    album = Column(String(200), nullable=True)
    genre = Column(String(80), nullable=True)
    year = Column(Integer, nullable=True)
    cover_url = Column(String, nullable=True)
    lrc_content = Column(Text, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Playlist(Base):
    __tablename__ = "playlist"

    id = Column(Integer, primary_key=True, index=True)
    owner_id = Column(Integer, ForeignKey("user.id"), nullable=False)
    name = Column(String, nullable=False)
    description = Column(String)
    thumbnail = Column(String)
    is_album = Column(Boolean, default=False)
    source = Column(String(10))
    source_playlist_id = Column(String)
    is_public = Column(Boolean, default=False)
    track_count = Column(Integer, default=0)
    total_duration = Column(Float, default=0.0)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, onupdate=datetime.utcnow)


class PlaylistTrack(Base):
    __tablename__ = "playlist_track"

    id = Column(Integer, primary_key=True, index=True)
    playlist_id = Column(Integer, ForeignKey("playlist.id"), nullable=False)
    track_id = Column(Integer, ForeignKey("track.id"), nullable=False)
    order = Column("order", Integer, nullable=False)
    added_at = Column(DateTime, default=datetime.utcnow)


# ──────────────────────────────────────────────────────────────────────────────
#  Backward-compat aliases (старый код кое-где импортирует множественные имена)
# ──────────────────────────────────────────────────────────────────────────────
TrackStatus = enum.Enum(
    "TrackStatus",
    {"QUEUED": "queued", "PLAYING": "playing", "FINISHED": "finished",
     "SKIPPED": "skipped", "ERROR": "error"},
    type=str,
)

RoomType = enum.Enum("RoomType", {"PUBLIC": "public", "PRIVATE": "private"}, type=str)


class RoomRoleEnum(str, enum.Enum):
    ADMIN = "admin"
    USER = "user"
    DJ = "dj"


# Старый код иногда импортирует `RoomUser` — это просто другое имя UserRoom.
RoomUser = UserRoom

# Некоторые модули обращаются к ассоциативной таблице как к Core-объекту.
user_room_association = UserRoom.__table__

