from datetime import datetime, timedelta

from app.database.models import PlaybackSession, RoomTrack
from app.domains.auth.service import AuthService
from app.domains.rooms.service import RoomService


def test_join_room_is_idempotent_for_existing_member(
    client,
    db_session,
    test_room,
    test_user,
    auth_headers,
):
    assert RoomService(db_session).join_room(test_room.id, test_user)

    response = client.post(f"/rooms/{test_room.id}/join", headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == {"success": True, "already_joined": True}


def test_join_room_rejects_members_when_at_capacity(
    client,
    db_session,
    test_room,
    test_user,
):
    test_room.max_users = 1
    db_session.commit()
    assert RoomService(db_session).join_room(test_room.id, test_user)

    auth = AuthService(db_session)
    other_user = auth.create_user(
        username="seconduser",
        email="second@example.com",
        password="password123",
    )
    token = auth.create_access_token(
        data={"sub": str(other_user.id), "username": other_user.username}
    )
    response = client.post(
        f"/rooms/{test_room.id}/join",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "Room is full"


def test_room_queue_rejects_duplicate_source_track(client, test_room, auth_headers):
    payload = {
        "source": "local",
        "source_track_id": "local-track-1",
        "title": "Local track",
        "artist": "Test artist",
        "duration": 12,
    }
    first = client.post(f"/rooms/{test_room.id}/tracks", json=payload, headers=auth_headers)
    assert first.status_code == 201

    duplicate = client.post(f"/rooms/{test_room.id}/tracks", json=payload, headers=auth_headers)
    assert duplicate.status_code == 409


def test_stream_queue_includes_download_state(client, db_session, test_room_track):
    test_room_track.queue_state = "waiting_download"
    db_session.commit()

    response = client.get(f"/stream/queue/{test_room_track.room_id}")

    assert response.status_code == 200
    assert response.json()["tracks"][0]["queue_state"] == "waiting_download"


def test_room_playback_rejects_track_until_download_finishes(
    client,
    db_session,
    test_room,
    test_room_track,
    user_token,
):
    test_room_track.queue_state = "waiting_download"
    db_session.commit()

    with client.websocket_connect(
        f"/ws/rooms/{test_room.id}?token={user_token}"
    ) as websocket:
        websocket.send_json({
            "type": "playback_control",
            "action": "play",
            "track_id": test_room_track.id,
        })

        result = None
        for _ in range(5):
            message = websocket.receive_json()
            if message.get("type") == "error":
                result = message
                break

    assert result is not None
    assert result["data"]["reason"] == "track_not_ready"
    db_session.refresh(test_room)
    assert test_room.now_playing_track_id is None


def test_ready_room_track_starts_and_streams_audio(
    client,
    db_session,
    test_room,
    test_room_track,
    test_track,
    user_token,
    tmp_path,
):
    from app.database.models import TrackAsset

    audio_file = tmp_path / "room-track.m4a"
    audio_file.write_bytes(b"room-audio-data")
    db_session.add(TrackAsset(
        track_id=test_track.id,
        source_type="local",
        local_path=str(audio_file),
        status="ready",
    ))
    test_room_track.queue_state = "ready"
    db_session.commit()

    with client.websocket_connect(
        f"/ws/rooms/{test_room.id}?token={user_token}"
    ) as websocket:
        websocket.send_json({
            "type": "playback_control",
            "action": "play",
            "track_id": test_room_track.id,
        })

        result = None
        for _ in range(8):
            message = websocket.receive_json()
            if message.get("type") == "command_result":
                result = message
                break

    assert result is not None
    assert result["data"]["ok"] is True
    db_session.refresh(test_room)
    assert test_room.now_playing_track_id == test_room_track.id

    response = client.get(
        f"/stream/room/{test_room.id}/stream?track={test_room_track.id}",
        headers={"Range": "bytes=0-4"},
    )
    assert response.status_code == 206
    assert response.headers["content-type"] == "audio/mp4"
    assert response.content == b"room-"


def test_replaying_current_played_track_requeues_following_tracks(
    client,
    db_session,
    test_room,
    test_room_track,
    user_token,
):
    next_track = RoomTrack(
        room_id=test_room.id,
        source="soundcloud",
        source_track_id="previously-played",
        title="Previously Played",
        artist="Test Artist",
        duration=120,
        stream_url="",
        order=2,
        added_by_id=test_room.creator_id,
        queue_state="played",
    )
    test_room_track.queue_state = "played"
    test_room.now_playing_track_id = test_room_track.id
    test_room.is_playing = False
    db_session.add(next_track)
    db_session.add(PlaybackSession(
        room_id=test_room.id,
        current_queue_item_id=test_room_track.id,
        playback_state="played",
        expected_end_at=datetime.utcnow() - timedelta(seconds=1),
    ))
    db_session.commit()

    with client.websocket_connect(
        f"/ws/rooms/{test_room.id}?token={user_token}"
    ) as websocket:
        websocket.send_json({
            "type": "playback_control",
            "action": "play",
            "track_id": test_room_track.id,
        })

        result = None
        for _ in range(8):
            message = websocket.receive_json()
            if message.get("type") == "command_result":
                result = message
                break

    assert result is not None
    assert result["data"]["ok"] is True
    db_session.refresh(test_room_track)
    db_session.refresh(next_track)
    session = db_session.query(PlaybackSession).filter_by(room_id=test_room.id).first()
    assert test_room_track.queue_state == "playing"
    assert next_track.queue_state == "ready"
    assert session.playback_state == "playing"


def test_clear_room_queue_stops_playback_before_deleting_items(
    client,
    db_session,
    test_room,
    test_room_track,
    auth_headers,
):
    test_room.now_playing_track_id = test_room_track.id
    test_room.is_playing = True
    test_room_track.queue_state = "playing"
    db_session.add(PlaybackSession(
        room_id=test_room.id,
        current_queue_item_id=test_room_track.id,
        playback_state="playing",
    ))
    db_session.commit()

    response = client.delete(
        f"/rooms/{test_room.id}/tracks",
        headers=auth_headers,
    )

    assert response.status_code == 204
    assert db_session.query(RoomTrack).filter_by(room_id=test_room.id).count() == 0
    db_session.refresh(test_room)
    session = db_session.query(PlaybackSession).filter_by(room_id=test_room.id).first()
    assert test_room.now_playing_track_id is None
    assert test_room.is_playing is False
    assert session.current_queue_item_id is None
    assert session.playback_state == "stopped"


def test_deleting_current_room_track_stops_playback(
    client,
    db_session,
    test_room,
    test_room_track,
    auth_headers,
):
    test_room.now_playing_track_id = test_room_track.id
    test_room.is_playing = True
    test_room_track.queue_state = "playing"
    db_session.add(PlaybackSession(
        room_id=test_room.id,
        current_queue_item_id=test_room_track.id,
        playback_state="playing",
    ))
    db_session.commit()

    response = client.delete(
        f"/rooms/{test_room.id}/tracks/{test_room_track.id}",
        headers=auth_headers,
    )

    assert response.status_code == 204
    assert db_session.query(RoomTrack).filter_by(id=test_room_track.id).first() is None
    db_session.refresh(test_room)
    session = db_session.query(PlaybackSession).filter_by(room_id=test_room.id).first()
    assert test_room.now_playing_track_id is None
    assert session.current_queue_item_id is None
    assert session.playback_state == "stopped"


def test_reorder_broadcast_preserves_queue_playability_metadata(
    client,
    db_session,
    test_room,
    test_room_track,
    user_token,
):
    next_track = RoomTrack(
        room_id=test_room.id,
        source="soundcloud",
        source_track_id="reordered-track",
        title="Reordered Track",
        artist="Test Artist",
        duration=120,
        stream_url="",
        order=2,
        added_by_id=test_room.creator_id,
        queue_state="ready",
    )
    db_session.add(next_track)
    db_session.commit()
    db_session.refresh(next_track)
    track_ids = [next_track.id, test_room_track.id]

    with client.websocket_connect(
        f"/ws/rooms/{test_room.id}?token={user_token}"
    ) as websocket:
        websocket.send_json({
            "type": "reorder_queue",
            "order": track_ids,
        })

        reordered = None
        for _ in range(8):
            message = websocket.receive_json()
            if message.get("type") == "queue_reordered":
                reordered = message.get("data")
                break

    assert reordered is not None
    assert [track["id"] for track in reordered["queue"]] == track_ids
    assert all(
        track["queue_state"] in {"ready", "playing"}
        for track in reordered["queue"]
    )
    assert [track["source_track_id"] for track in reordered["queue"]] == [
        "reordered-track",
        test_room_track.source_track_id,
    ]
