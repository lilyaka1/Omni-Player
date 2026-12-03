from app.database.models import Playlist, PlaylistTrack, Track, UserTrack


def test_favorite_toggle_updates_profile_likes(client, db_session, test_user, test_track, auth_headers):
    db_session.add(UserTrack(user_id=test_user.id, track_id=test_track.id))
    db_session.commit()

    url = f"/api/player/library/{test_track.id}/favorite"
    response = client.put(url, json={"is_favorite": True}, headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == {
        "track_id": test_track.id,
        "is_favorite": True,
        "changed": True,
    }

    repeated = client.put(url, json={"is_favorite": True}, headers=auth_headers)
    assert repeated.status_code == 200
    assert repeated.json()["changed"] is False

    likes = client.get(f"/api/profiles/{test_user.id}/likes")
    assert [item["id"] for item in likes.json()["items"]] == [test_track.id]

    removed = client.put(url, json={"is_favorite": False}, headers=auth_headers)
    assert removed.status_code == 200
    assert removed.json()["changed"] is True
    assert client.get(f"/api/profiles/{test_user.id}/likes").json()["items"] == []


def test_favorite_requires_track_in_users_library(client, test_track, auth_headers):
    response = client.put(
        f"/api/player/library/{test_track.id}/favorite",
        json={"is_favorite": True},
        headers=auth_headers,
    )
    assert response.status_code == 404


def test_playlist_create_update_add_remove_and_delete(
    client,
    db_session,
    test_user,
    test_track,
    auth_headers,
):
    db_session.add(UserTrack(user_id=test_user.id, track_id=test_track.id))
    db_session.commit()

    created = client.post(
        "/api/player/playlists",
        json={"name": "  Road trip  "},
        headers=auth_headers,
    )
    assert created.status_code == 201
    playlist = created.json()
    assert playlist["name"] == "Road trip"
    assert playlist["track_count"] == 0

    duplicate = client.post(
        "/api/player/playlists",
        json={"name": "ROAD TRIP"},
        headers=auth_headers,
    )
    assert duplicate.status_code == 409

    empty_name = client.post(
        "/api/player/playlists",
        json={"name": "   "},
        headers=auth_headers,
    )
    assert empty_name.status_code == 422

    add_url = f"/api/player/playlists/{playlist['id']}/tracks"
    added = client.post(add_url, json={"track_id": test_track.id}, headers=auth_headers)
    assert added.status_code == 201
    assert added.json()["track_count"] == 1
    assert added.json()["total_duration"] == test_track.duration
    playlist_tracks = client.get(
        f"/api/player/playlists/{playlist['id']}/tracks",
        headers=auth_headers,
    )
    assert [item["id"] for item in playlist_tracks.json()["tracks"]] == [test_track.id]

    duplicate_track = client.post(add_url, json={"track_id": test_track.id}, headers=auth_headers)
    assert duplicate_track.status_code == 409

    removed = client.delete(
        f"/api/player/playlists/{playlist['id']}/tracks/{test_track.id}",
        headers=auth_headers,
    )
    assert removed.status_code == 200
    assert removed.json()["track_count"] == 0

    updated = client.patch(
        f"/api/player/playlists/{playlist['id']}",
        json={"name": "Road tunes"},
        headers=auth_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Road tunes"

    deleted = client.delete(f"/api/player/playlists/{playlist['id']}", headers=auth_headers)
    assert deleted.status_code == 200
    assert deleted.json() == {"success": True}
    assert client.get("/api/player/playlists", headers=auth_headers).json()["items"] == []


def test_public_playlists_are_listed_by_track_count_and_tracks_are_accessible(
    client,
    db_session,
    test_user,
    test_track,
    auth_headers,
):
    db_session.add(UserTrack(user_id=test_user.id, track_id=test_track.id))
    db_session.flush()
    public_playlist = Playlist(
        owner_id=test_user.id,
        name="Public mix",
        is_public=True,
        track_count=1,
    )
    private_playlist = Playlist(
        owner_id=test_user.id,
        name="Private mix",
        is_public=False,
        track_count=20,
    )
    more_popular_playlist = Playlist(
        owner_id=test_user.id,
        name="More popular mix",
        is_public=True,
        track_count=2,
    )
    db_session.add_all([public_playlist, private_playlist, more_popular_playlist])
    db_session.flush()
    db_session.add(PlaylistTrack(
        playlist_id=public_playlist.id,
        track_id=test_track.id,
        order=0,
    ))
    db_session.commit()

    catalog = client.get("/api/player/playlists/public")
    assert catalog.status_code == 200
    assert [item["name"] for item in catalog.json()["items"]] == [
        "More popular mix",
        "Public mix",
    ]

    tracks = client.get(
        f"/api/player/playlists/public/{public_playlist.id}/tracks",
        headers=auth_headers,
    )
    assert tracks.status_code == 200
    assert tracks.json()["tracks"][0]["in_library"] is True

    anonymous_tracks = client.get(
        f"/api/player/playlists/public/{public_playlist.id}/tracks",
    )
    assert anonymous_tracks.status_code == 200
    assert anonymous_tracks.json()["tracks"][0]["in_library"] is False

    private_tracks = client.get(
        f"/api/player/playlists/public/{private_playlist.id}/tracks",
        headers=auth_headers,
    )
    assert private_tracks.status_code == 404


def test_playlist_visibility_can_be_managed(client, auth_headers):
    created = client.post(
        "/api/player/playlists",
        json={"name": "Community mix", "is_public": True},
        headers=auth_headers,
    )
    assert created.status_code == 201
    assert created.json()["is_public"] is True

    updated = client.patch(
        f"/api/player/playlists/{created.json()['id']}",
        json={"is_public": False},
        headers=auth_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["is_public"] is False


def test_playlist_creation_accepts_library_tracks_and_reordering(
    client,
    db_session,
    test_user,
    test_track,
    auth_headers,
):
    second_track = Track(
        source="soundcloud",
        source_track_id="sc_test_playlist_2",
        source_page_url="https://soundcloud.com/test/second",
        title="Second Track",
        artist="Test Artist",
        duration=90.0,
        stream_url="https://example.com/second.mp3",
        stream_url_expires_at=test_track.stream_url_expires_at,
        processing_status="ready",
        processing_progress=100,
    )
    db_session.add(second_track)
    db_session.flush()
    db_session.add_all([
        UserTrack(user_id=test_user.id, track_id=test_track.id),
        UserTrack(user_id=test_user.id, track_id=second_track.id),
    ])
    test_user.display_name = "Playlist Author"
    db_session.commit()

    created = client.post(
        "/api/player/playlists",
        json={
            "name": "Selected tracks",
            "track_ids": [second_track.id, test_track.id],
        },
        headers=auth_headers,
    )
    assert created.status_code == 201
    playlist = created.json()
    assert playlist["owner_id"] == test_user.id
    assert playlist["owner_name"] == "Playlist Author"
    assert playlist["track_count"] == 2
    assert playlist["total_duration"] == second_track.duration + test_track.duration

    playlist_url = f"/api/player/playlists/{playlist['id']}"
    tracks_url = f"{playlist_url}/tracks"
    listed = client.get(tracks_url, headers=auth_headers).json()["tracks"]
    assert [track["id"] for track in listed] == [second_track.id, test_track.id]

    reordered = client.put(
        f"{tracks_url}/order",
        json={"track_ids": [test_track.id, second_track.id]},
        headers=auth_headers,
    )
    assert reordered.status_code == 200
    listed = client.get(tracks_url, headers=auth_headers).json()["tracks"]
    assert [track["id"] for track in listed] == [test_track.id, second_track.id]

    invalid_order = client.put(
        f"{tracks_url}/order",
        json={"track_ids": [test_track.id]},
        headers=auth_headers,
    )
    assert invalid_order.status_code == 422


def test_playlist_creation_requires_tracks_in_owners_library(
    client,
    test_track,
    auth_headers,
):
    response = client.post(
        "/api/player/playlists",
        json={"name": "Unavailable track", "track_ids": [test_track.id]},
        headers=auth_headers,
    )
    assert response.status_code == 404
    assert client.get("/api/player/playlists", headers=auth_headers).json()["items"] == []


def test_playlist_cover_can_be_uploaded_and_cleared(
    client,
    auth_headers,
    monkeypatch,
    tmp_path,
):
    from app.player import routes as player_routes

    monkeypatch.setattr(player_routes, "COVERS_DIR", tmp_path)
    created = client.post(
        "/api/player/playlists",
        json={"name": "Cover test"},
        headers=auth_headers,
    )
    playlist_id = created.json()["id"]
    cover_url = f"/api/player/playlists/{playlist_id}/cover"

    uploaded = client.post(
        cover_url,
        files={"file": ("cover.png", b"image-data", "image/png")},
        headers=auth_headers,
    )
    assert uploaded.status_code == 200
    assert uploaded.json()["cover_url"].endswith(".png")
    assert uploaded.json()["playlist"]["thumbnail"] == uploaded.json()["cover_url"]
    assert list(tmp_path.rglob("*.png"))

    removed = client.delete(cover_url, headers=auth_headers)
    assert removed.status_code == 200
    assert removed.json()["playlist"]["thumbnail"] is None


def test_playlist_changes_require_ownership(client, db_session, test_user, auth_headers):
    from app.domains.auth.service import AuthService

    other_user = AuthService(db_session).create_user(
        username="otheruser",
        email="other@example.com",
        password="password123",
    )
    playlist = Playlist(owner_id=other_user.id, name="Private list")
    db_session.add(playlist)
    db_session.commit()
    db_session.refresh(playlist)

    assert client.patch(
        f"/api/player/playlists/{playlist.id}",
        json={"name": "Changed"},
        headers=auth_headers,
    ).status_code == 403
    assert client.delete(
        f"/api/player/playlists/{playlist.id}",
        headers=auth_headers,
    ).status_code == 403
    assert client.post(
        f"/api/player/playlists/{playlist.id}/tracks",
        json={"track_id": 1},
        headers=auth_headers,
    ).status_code == 403
    assert client.put(
        f"/api/player/playlists/{playlist.id}/tracks/order",
        json={"track_ids": []},
        headers=auth_headers,
    ).status_code == 403
    assert client.post(
        f"/api/player/playlists/{playlist.id}/cover",
        files={"file": ("cover.png", b"cover", "image/png")},
        headers=auth_headers,
    ).status_code == 403
    assert test_user.id != other_user.id


def test_playlist_missing_resources_return_not_found(client, auth_headers):
    assert client.delete("/api/player/playlists/999999", headers=auth_headers).status_code == 404
    assert client.post(
        "/api/player/playlists/999999/tracks",
        json={"track_id": 1},
        headers=auth_headers,
    ).status_code == 404
