import asyncio
import importlib

from app.room.providers.soundcloud import soundcloud_client
from app.services.room_track_availability import is_room_track_downloadable


def test_room_track_availability_requires_full_progressive_soundcloud(monkeypatch):
    async def get_raw_track_info(_track_id):
        return {
            "formats": [{"format_id": "http_mp3", "ext": "mp3", "url": "https://audio.example/full.mp3"}],
        }

    monkeypatch.setattr(soundcloud_client, "get_raw_track_info", get_raw_track_info)

    assert asyncio.run(is_room_track_downloadable("soundcloud", "https://soundcloud.com/a/b"))
    assert not asyncio.run(is_room_track_downloadable("youtube", "video-id"))


def test_room_track_availability_rejects_preview_and_unavailable_metadata(monkeypatch):
    async def preview_info(_track_id):
        return {
            "is_preview": True,
            "formats": [{"format_id": "http_mp3", "ext": "mp3", "url": "https://audio.example/preview.mp3"}],
        }

    monkeypatch.setattr(soundcloud_client, "get_raw_track_info", preview_info)
    assert not asyncio.run(is_room_track_downloadable("soundcloud", "https://soundcloud.com/a/preview"))

    async def unavailable_info(_track_id):
        return {"formats": [{"format_id": "hls", "ext": "m4a", "url": "https://audio.example/stream.m3u8"}]}

    monkeypatch.setattr(soundcloud_client, "get_raw_track_info", unavailable_info)
    assert not asyncio.run(is_room_track_downloadable("soundcloud", "https://soundcloud.com/a/unavailable"))


def test_room_search_only_returns_verified_tracks(client, auth_headers, test_room, monkeypatch):
    room_routes = importlib.import_module("app.domains.rooms.router")
    candidates = [
        {"id": "soundcloud:full", "source": "soundcloud", "source_track_id": "full", "title": "Full"},
        {"id": "soundcloud:preview", "source": "soundcloud", "source_track_id": "preview", "title": "Preview"},
    ]

    async def search_soundcloud(_query, limit):
        assert limit == 6
        return candidates

    async def is_downloadable(_source, track_id):
        return track_id == "full"

    monkeypatch.setattr(room_routes, "search_soundcloud", search_soundcloud)
    monkeypatch.setattr(room_routes, "is_room_track_downloadable", is_downloadable)

    response = client.get(
        f"/rooms/{test_room.id}/track-search?q=test&limit=6",
        headers=auth_headers,
    )

    assert response.status_code == 200
    data = response.json()
    assert [track["title"] for track in data["tracks"]] == ["Full"]
    assert data["tracks"][0]["room_downloadable"] is True


def test_room_track_add_rejects_unverified_candidate(client, auth_headers, test_room, monkeypatch):
    room_routes = importlib.import_module("app.domains.rooms.router")

    async def is_not_downloadable(_source, _track_id):
        return False

    monkeypatch.setattr(room_routes, "is_room_track_downloadable", is_not_downloadable)
    response = client.post(
        f"/rooms/{test_room.id}/tracks",
        headers=auth_headers,
        json={
            "source": "soundcloud",
            "source_track_id": "https://soundcloud.com/artist/track",
            "title": "Unavailable",
            "artist": "Artist",
        },
    )

    assert response.status_code == 422
    assert "полностью доступные" in response.json()["detail"]
