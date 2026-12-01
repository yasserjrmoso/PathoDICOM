"""Login, session cookie and the routes it protects."""

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.config import Settings
from app.main import create_app
from app.storage import Storage

from .conftest import TEST_PASSWORD, TEST_USER

SECRET = "k" * 32


# -- passwords and tokens -------------------------------------------------------
def test_password_hash_round_trip():
    stored = auth.hash_password("secret-1")
    assert auth.verify_password("secret-1", stored)
    assert not auth.verify_password("secret-2", stored)
    assert not auth.verify_password("secret-1", "not-a-hash")
    assert auth.hash_password("same") != auth.hash_password("same")  # random salt


def test_token_round_trip():
    assert auth.read_token(auth.create_token("alice", SECRET), SECRET) == "alice"


@pytest.mark.parametrize(
    "token",
    [
        auth.create_token("alice", SECRET).replace("alice", "admin"),  # changed username
        auth.create_token("alice", "x" * 32),  # signed with another secret
        auth.create_token("alice", SECRET, now=0),  # expired long ago
        "garbage",
    ],
)
def test_bad_tokens_are_rejected(token: str):
    assert auth.read_token(token, SECRET) is None


def test_short_secret_is_never_accepted():
    assert auth.read_token(auth.create_token("alice", "short"), "short") is None


# -- API ------------------------------------------------------------------------
@pytest.mark.parametrize(
    "path",
    [
        "/api/me",
        "/api/slides",
        "/api/slides/s1",
        "/api/slides/s1/thumbnail",
        "/api/slides/s1/tiles/0/0/0.jpg",
        "/api/slides/s1/annotations",
    ],
)
def test_routes_need_login(anonymous_client: TestClient, path: str):
    assert anonymous_client.get(path).status_code == 401


def test_annotations_cannot_be_saved_without_login(anonymous_client: TestClient):
    body = {"type": "FeatureCollection", "features": []}
    assert anonymous_client.put("/api/slides/s1/annotations", json=body).status_code == 401


def test_health_is_public(anonymous_client: TestClient):
    assert anonymous_client.get("/api/health").status_code == 200


@pytest.mark.parametrize(
    "username, password",
    [(TEST_USER, "wrong password"), ("someone-else", TEST_PASSWORD), ("", "")],
)
def test_wrong_credentials_are_rejected(anonymous_client: TestClient, username, password):
    response = anonymous_client.post(
        "/api/login", json={"username": username, "password": password}
    )
    assert response.status_code == 401
    assert auth.COOKIE_NAME not in response.cookies


def test_login_sets_a_protected_cookie(anonymous_client: TestClient):
    response = anonymous_client.post(
        "/api/login", json={"username": TEST_USER, "password": TEST_PASSWORD}
    )
    assert response.status_code == 200
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/api" in cookie
    assert anonymous_client.get("/api/me").json() == {"username": TEST_USER}


def test_logout_ends_the_session(client: TestClient):
    assert client.get("/api/me").status_code == 200
    client.post("/api/logout")
    assert client.get("/api/me").status_code == 401


def test_forged_cookie_is_rejected(anonymous_client: TestClient):
    anonymous_client.cookies.set(auth.COOKIE_NAME, auth.create_token(TEST_USER, "f" * 32))
    assert anonymous_client.get("/api/me").status_code == 401


def test_server_refuses_to_start_without_login_setup(storage: Storage):
    app = create_app(Settings(auth_password_hash="", session_secret=""), storage)
    with pytest.raises(RuntimeError, match="SESSION_SECRET"):
        with TestClient(app):  # entering the client runs the startup checks
            pass
