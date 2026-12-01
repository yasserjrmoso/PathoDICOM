"""Shared fixtures: an in-memory bucket and a test client that is already logged in."""

import uuid

import fsspec
import pytest
from fastapi.testclient import TestClient

from app.auth import hash_password
from app.config import Settings
from app.main import create_app
from app.storage import Storage

TEST_USER = "tester"
TEST_PASSWORD = "correct horse battery staple"
TEST_SETTINGS = Settings(
    auth_username=TEST_USER,
    auth_password_hash=hash_password(TEST_PASSWORD),
    session_secret="s" * 32,
)


def logged_in_client(storage: Storage) -> TestClient:
    client = TestClient(create_app(TEST_SETTINGS, storage))
    response = client.post("/api/login", json={"username": TEST_USER, "password": TEST_PASSWORD})
    assert response.status_code == 200
    return client


@pytest.fixture
def storage() -> Storage:
    fs = fsspec.filesystem("memory")
    root = f"/test-{uuid.uuid4().hex}"
    return Storage(fs, root, TEST_SETTINGS, "memory")


@pytest.fixture
def client(storage: Storage) -> TestClient:
    return logged_in_client(storage)


@pytest.fixture
def anonymous_client(storage: Storage) -> TestClient:
    return TestClient(create_app(TEST_SETTINGS, storage))
