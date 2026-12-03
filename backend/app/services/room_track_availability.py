import asyncio
import logging
from typing import Any, Dict, Optional

from app.room.providers.soundcloud import soundcloud_client
from app.services.track_availability import AvailabilityStatus, classify_soundcloud_metadata

logger = logging.getLogger(__name__)


async def is_room_track_downloadable(source: str, source_track_id: str) -> bool:
    """Fail closed unless SoundCloud exposes a full progressive audio format."""
    if str(source).lower() not in ("soundcloud", "sourceenum.soundcloud") or not source_track_id:
        return False

    try:
        metadata: Optional[Dict[str, Any]] = await asyncio.wait_for(
            soundcloud_client.get_raw_track_info(source_track_id),
            timeout=16,
        )
    except asyncio.TimeoutError:
        logger.warning("SoundCloud availability check timed out for room track %s", source_track_id)
        return False

    if metadata and metadata.get("is_preview") is True:
        return False
    return classify_soundcloud_metadata(metadata) == AvailabilityStatus.FULL
