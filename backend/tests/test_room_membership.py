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
