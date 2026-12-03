from app.database.models import Playlist, UserTrack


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
    assert test_user.id != other_user.id


def test_playlist_missing_resources_return_not_found(client, auth_headers):
    assert client.delete("/api/player/playlists/999999", headers=auth_headers).status_code == 404
    assert client.post(
        "/api/player/playlists/999999/tracks",
        json={"track_id": 1},
        headers=auth_headers,
    ).status_code == 404
