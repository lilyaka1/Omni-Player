import asyncio
from datetime import datetime, timedelta

from app.database.models import Track, TrackLyrics, UserTrack, UserTrackOverride
from app.domains.auth.service import AuthService
from app.player import routes as player_routes


def test_lrclib_lookup_sends_global_track_metadata(monkeypatch, test_track):
    class FakeResponse:
        status_code = 200
        is_success = True
        headers = {}

        @staticmethod
        def json():
            return {
                "id": 123,
                "syncedLyrics": "[00:00.00]Provider line",
                "instrumental": False,
            }

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_value, traceback):
            return None

        async def get(self, url, *, params, headers):
            assert url == "https://lrclib.net/api/get"
            assert params == {
                "track_name": test_track.title,
                "artist_name": test_track.artist,
                "duration": "180",
            }
            assert "Omni-Player" in headers["User-Agent"]
            return FakeResponse()

    monkeypatch.setattr(
        player_routes.httpx,
        "AsyncClient",
        lambda **kwargs: FakeClient(),
    )

    result = asyncio.run(player_routes._fetch_lrclib_lyrics(test_track))
    assert result == ("[00:00.00]Provider line", "123", False)


def _create_user(db_session, username):
    auth = AuthService(db_session)
    return auth.create_user(
        username=username,
        email=f"{username}@example.com",
        password="password123",
    )


def _headers_for(db_session, user):
    token = AuthService(db_session).create_access_token(
        data={"sub": str(user.id), "username": user.username}
    )
    return {"Authorization": f"Bearer {token}"}


def _add_track_for_users(db_session, *users):
    track = Track(
        source="soundcloud",
        source_track_id="shared-track",
        source_page_url="https://soundcloud.com/test/shared-track",
        title="Original title",
        artist="Original artist",
        album="Original album",
        genre="Original genre",
        year=2020,
        duration=180,
        stream_url="https://example.com/stream.mp3",
        stream_url_expires_at=datetime.utcnow() + timedelta(hours=1),
        thumbnail_url="/original-cover.jpg",
    )
    db_session.add(track)
    db_session.flush()
    for user in users:
        db_session.add(UserTrack(user_id=user.id, track_id=track.id))
    db_session.commit()
    return track


def test_metadata_and_cover_are_private(
    client,
    db_session,
    test_user,
    auth_headers,
    monkeypatch,
    tmp_path,
):
    other_user = _create_user(db_session, "otheruser")
    track = _add_track_for_users(db_session, test_user, other_user)
    monkeypatch.setattr(player_routes, "COVERS_DIR", tmp_path)

    response = client.patch(
        f"/api/player/library/{track.id}",
        headers=auth_headers,
        json={"title": "My title", "artist": "My artist"},
    )
    assert response.status_code == 200
    assert response.json()["track"]["title"] == "My title"

    cover_response = client.post(
        f"/api/player/library/{track.id}/cover",
        headers=auth_headers,
        files={"file": ("personal.png", b"\x89PNG\r\n\x1a\nimage", "image/png")},
    )
    assert cover_response.status_code == 200
    personal_cover_url = cover_response.json()["cover_url"]
    assert (tmp_path / f"user_{test_user.id}" / personal_cover_url.rsplit("/", 1)[-1]).is_file()

    db_session.expire_all()
    original = db_session.query(Track).filter(Track.id == track.id).one()
    assert original.title == "Original title"
    assert original.artist == "Original artist"
    assert original.thumbnail_url == "/original-cover.jpg"

    owner_library = client.get("/api/player/library", headers=auth_headers).json()["tracks"]
    other_library = client.get(
        "/api/player/library",
        headers=_headers_for(db_session, other_user),
    ).json()["tracks"]
    assert owner_library[0]["track"]["title"] == "My title"
    assert owner_library[0]["track"]["thumbnail_url"] == personal_cover_url
    assert other_library[0]["track"]["title"] == "Original title"
    assert other_library[0]["track"]["thumbnail_url"] == "/original-cover.jpg"


def test_lrc_is_private_with_shared_lrclib_fallback(
    client,
    db_session,
    test_user,
    auth_headers,
    monkeypatch,
):
    other_user = _create_user(db_session, "lyricsuser")
    outsider = _create_user(db_session, "outsider")
    track = _add_track_for_users(db_session, test_user, other_user)
    url = f"/api/player/library/{track.id}/lyrics"
    other_headers = _headers_for(db_session, other_user)
    shared_lrc = "[00:00.00]Shared line\n[00:02.00]Next shared line"
    fetches = []

    async def fake_fetch_lrclib(requested_track):
        fetches.append(requested_track.id)
        return shared_lrc, "lrclib-track-id", False

    monkeypatch.setattr(player_routes, "_fetch_lrclib_lyrics", fake_fetch_lrclib)

    shared_response = client.get(url, headers=auth_headers)
    assert shared_response.json() == {
        "lrc": shared_lrc,
        "source": "lrclib",
        "instrumental": False,
    }
    assert client.get(url, headers=other_headers).json()["lrc"] == shared_lrc
    assert fetches == [track.id]
    assert client.get(url, headers=_headers_for(db_session, outsider)).status_code == 404

    metadata_response = client.patch(
        f"/api/player/library/{track.id}",
        headers=auth_headers,
        json={"title": "My lyric title"},
    )
    assert metadata_response.status_code == 200

    wrong_extension_response = client.put(
        url,
        headers=auth_headers,
        files={"file": ("lyrics.txt", b"[00:00.00]Line", "text/plain")},
    )
    assert wrong_extension_response.status_code == 400

    invalid_response = client.put(
        url,
        headers=auth_headers,
        files={"file": ("invalid.lrc", b"No timestamp", "text/plain")},
    )
    assert invalid_response.status_code == 400

    lrc_content = "[ti:Personal song]\n[00:00.00]First line\n[00:02.50]Second line"
    upload_response = client.put(
        url,
        headers=auth_headers,
        files={"file": ("personal.lrc", lrc_content.encode(), "text/plain")},
    )
    assert upload_response.status_code == 200
    assert upload_response.json()["lrc"] == lrc_content
    assert client.get(url, headers=auth_headers).json()["lrc"] == lrc_content
    assert client.get(url, headers=other_headers).json()["lrc"] == shared_lrc

    db_session.expire_all()
    override = db_session.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == test_user.id,
        UserTrackOverride.track_id == track.id,
    ).one()
    assert override.lrc_content == lrc_content
    shared_record = db_session.query(TrackLyrics).filter(
        TrackLyrics.track_id == track.id,
    ).one()
    assert shared_record.lrc_content == shared_lrc
    assert shared_record.provider_track_id == "lrclib-track-id"

    delete_response = client.delete(url, headers=auth_headers)
    assert delete_response.status_code == 200
    assert client.get(url, headers=auth_headers).json()["lrc"] == shared_lrc
    assert client.get(url, headers=other_headers).json()["lrc"] == shared_lrc
    db_session.expire_all()
    override = db_session.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == test_user.id,
        UserTrackOverride.track_id == track.id,
    ).one()
    assert override.title == "My lyric title"
    assert override.lrc_content is None


def test_lrclib_search_and_selected_result_are_saved(
    client,
    db_session,
    test_user,
    auth_headers,
    monkeypatch,
):
    track = _add_track_for_users(db_session, test_user)
    search_url = f"/api/player/library/{track.id}/lyrics/search"
    lrc_content = "[00:00.00]Found line\n[00:02.00]Next line"

    class FakeResponse:
        status_code = 200
        is_success = True
        headers = {}

        @staticmethod
        def json():
            return [
                {
                    "id": 456,
                    "trackName": "Original title",
                    "artistName": "Original artist",
                    "albumName": "Original album",
                    "duration": 180,
                    "syncedLyrics": lrc_content,
                },
                {
                    "id": 457,
                    "trackName": "Unsynced result",
                    "syncedLyrics": None,
                },
            ]

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_value, traceback):
            return None

        async def get(self, url, *, params, headers):
            assert url == "https://lrclib.net/api/search"
            assert params == {"q": "Original title"}
            assert "Omni-Player" in headers["User-Agent"]
            return FakeResponse()

    monkeypatch.setattr(
        player_routes.httpx,
        "AsyncClient",
        lambda **kwargs: FakeClient(),
    )

    search_response = client.get(
        search_url,
        params={"q": "Original title"},
        headers=auth_headers,
    )
    assert search_response.status_code == 200
    assert search_response.json()["results"] == [{
        "id": "456",
        "trackName": "Original title",
        "artistName": "Original artist",
        "albumName": "Original album",
        "duration": 180,
        "syncedLyrics": lrc_content,
    }]

    override = UserTrackOverride(
        user_id=test_user.id,
        track_id=track.id,
        lrc_content="[00:00.00]Previous personal lyrics",
    )
    db_session.add(override)
    db_session.commit()
    select_response = client.post(
        f"{search_url}/select",
        headers=auth_headers,
        json={"lrc": lrc_content},
    )
    assert select_response.status_code == 200
    assert select_response.json() == {
        "success": True,
        "lrc": lrc_content,
        "source": "personal",
    }

    db_session.expire_all()
    selected = db_session.query(UserTrackOverride).filter(
        UserTrackOverride.user_id == test_user.id,
        UserTrackOverride.track_id == track.id,
    ).one()
    assert selected.lrc_content == lrc_content
    assert client.get(
        f"/api/player/library/{track.id}/lyrics",
        headers=auth_headers,
    ).json()["lrc"] == lrc_content
