"""Login: one account from the environment and a signed session cookie.

The password is stored only as a scrypt hash (AUTH_PASSWORD_HASH). After a successful login
the browser gets a cookie "<username>:<expiry>:<signature>", signed with SESSION_SECRET.
The server keeps no session state: it checks the signature and the expiry on every request.

Create a password hash with:
    python -m app.auth
"""

import hashlib
import hmac
import secrets
import time

COOKIE_NAME = "pathodicom_session"
SESSION_SECONDS = 8 * 60 * 60  # one working day, then log in again
MIN_SECRET_LENGTH = 32


# -- passwords ------------------------------------------------------------------
def hash_password(password: str, salt: bytes | None = None) -> str:
    """Return "scrypt:<salt hex>:<hash hex>". scrypt is slow on purpose, so guessing is slow too."""
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt:{salt.hex()}:{digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, _ = stored.split(":")
        salt = bytes.fromhex(salt_hex)
    except ValueError:
        return False
    if scheme != "scrypt":
        return False
    # compare_digest takes the same time whether the first or the last character differs
    return hmac.compare_digest(hash_password(password, salt), stored)


# -- session tokens -------------------------------------------------------------
def _sign(payload: str, secret: str) -> str:
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def create_token(username: str, secret: str, now: float | None = None) -> str:
    expires = int(now if now is not None else time.time()) + SESSION_SECONDS
    payload = f"{username}:{expires}"
    return f"{payload}:{_sign(payload, secret)}"


def read_token(token: str, secret: str, now: float | None = None) -> str | None:
    """The username if the token is genuine and not expired, otherwise None."""
    if len(secret) < MIN_SECRET_LENGTH:
        return None
    try:
        username, expires, signature = token.rsplit(":", 2)
    except ValueError:
        return None
    if not hmac.compare_digest(signature, _sign(f"{username}:{expires}", secret)):
        return None  # changed or forged
    if not expires.isdigit() or int(expires) < (now if now is not None else time.time()):
        return None
    return username


if __name__ == "__main__":
    import getpass

    first = getpass.getpass("New password: ")
    if len(first) < 8:
        raise SystemExit("Use at least 8 characters.")
    if getpass.getpass("Repeat password: ") != first:
        raise SystemExit("Passwords do not match.")
    print(f"AUTH_PASSWORD_HASH={hash_password(first)}")
