from enum import Enum
from typing import Dict, Optional


class AvailabilityStatus(str, Enum):
    FULL = 'FULL'
    PREVIEW_ONLY = 'PREVIEW_ONLY'
    RESTRICTED = 'RESTRICTED'
    UNKNOWN = 'UNKNOWN'


def _has_full_progressive_format(formats: list) -> bool:
    if not formats:
        return False
    for f in formats:
        fmt_id = str(f.get('format_id', '')).lower()
        url = f.get('url') or ''
        ext = (f.get('ext') or '').lower()
        # direct HTTP progressive formats usually have mp3/aac/m4a/opus and not hls/dash
        if 'm3u8' in fmt_id or 'hls' in fmt_id or 'dash' in fmt_id:
            continue
        if ext in ('mp3', 'aac', 'm4a', 'opus') and url:
            return True
    return False


def classify_soundcloud_metadata(metadata: Optional[Dict]) -> AvailabilityStatus:
    """
    Lightweight classifier for SoundCloud track metadata (yt-dlp info dict).

    Only explicit DRM/protection fields are treated as proof of DRM.  Missing
    formats, short durations, HLS and extraction errors are deliberately not
    treated as DRM: SoundCloud snippets and unreleased tracks are valid search
    results too.
    """
    if not metadata or not isinstance(metadata, dict):
        return AvailabilityStatus.UNKNOWN

    drm_fields = ('drm', 'is_drm', 'protected', 'encrypted', 'encryption')
    if any(metadata.get(field) is True for field in drm_fields):
        return AvailabilityStatus.RESTRICTED
    protection = str(metadata.get('protection') or metadata.get('media_protection') or '').lower()
    if any(marker in protection for marker in ('drm', 'encrypted', 'protected')):
        return AvailabilityStatus.RESTRICTED

    # Formats check
    formats = metadata.get('formats') or []
    if _has_full_progressive_format(formats):
        return AvailabilityStatus.FULL

    return AvailabilityStatus.UNKNOWN
