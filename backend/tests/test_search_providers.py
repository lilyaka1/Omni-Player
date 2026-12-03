import asyncio

from app.domains.tracks import service
from app.services.track_availability import AvailabilityStatus, classify_soundcloud_metadata


def test_soundcloud_short_snippet_is_not_filtered_as_drm():
    assert classify_soundcloud_metadata({"duration": 12, "formats": []}) == AvailabilityStatus.UNKNOWN


def test_soundcloud_explicit_drm_is_restricted():
    assert classify_soundcloud_metadata({"drm": True}) == AvailabilityStatus.RESTRICTED


def test_search_all_keeps_results_when_one_provider_fails(monkeypatch):
    async def spotify(_query, limit=20):
        raise RuntimeError("Spotify unavailable")

    async def youtube(_query, limit=20):
        return [{"id": "youtube:abc", "provider": "youtube"}]

    async def soundcloud(_query, limit=20):
        return [{"id": "soundcloud:123", "provider": "soundcloud"}]

    async def deezer(_query, limit=20):
        return [{"id": "deezer:123", "provider": "deezer", "title": "Demo", "artist": "Artist"}]

    monkeypatch.setattr(service, "search_spotify", spotify)
    monkeypatch.setattr(service, "search_youtube", youtube)
    monkeypatch.setattr(service, "search_soundcloud", soundcloud)
    monkeypatch.setattr(service, "search_deezer", deezer)

    result = asyncio.run(service.search_all("demo", ["deezer", "spotify", "youtube", "soundcloud"]))
    assert result["deezer"][0]["id"] == "deezer:123"
    assert result["spotify"] == []
    assert result["youtube"][0]["id"] == "youtube:abc"
    assert result["soundcloud"][0]["id"] == "soundcloud:123"