#!/usr/bin/env bash
# One-step start for PathoDICOM: clone the repo, run ./start.sh, open the printed address.
#
# What it does (each step is skipped if it was already done, so it is safe to run again):
#   1. checks that Docker, Docker Compose and openssl are installed
#   2. creates .env with random secrets and a login password (asks for one, or makes one up)
#   3. creates a self-signed HTTPS certificate for localhost
#   4. builds and starts all containers, then waits until the viewer answers
set -euo pipefail
cd "$(dirname "$0")" # always run from the repo root

say() { printf '\n\033[1m%s\033[0m\n' "$*"; } # bold step title
fail() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}

# -- 1. requirements --------------------------------------------------------------
say "1/4 Checking requirements"
command -v docker >/dev/null || fail "Docker is not installed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing (the 'docker compose' command)."
command -v openssl >/dev/null || fail "openssl is not installed."
docker info >/dev/null 2>&1 ||
  fail "Cannot talk to Docker. Is it running? On Linux, add yourself to the docker group
       (sudo usermod -aG docker \$USER, then log out and in) or run: sudo ./start.sh"

# depends_on with "required"/healthcheck conditions needs Compose 2.23 or newer
compose_version=$(docker compose version --short | sed 's/^v//')
if [ "$(printf '%s\n' 2.23.0 "$compose_version" | sort -V | head -n1)" != 2.23.0 ]; then
  fail "Docker Compose $compose_version is too old; version 2.23 or newer is needed."
fi
echo "Docker and Docker Compose $compose_version: OK"

# -- 2. settings (.env) ------------------------------------------------------------
say "2/4 Settings (.env)"
username=$(sed -n 's/^AUTH_USERNAME=//p' .env.example)
password="" # only set when this run creates the login, so it can be shown at the end
if [ -f .env ]; then
  echo ".env already exists: keeping it (delete it to start over with new secrets)."
else
  # login password: asked for when someone is at the keyboard, otherwise generated
  if [ -t 0 ]; then
    read -rsp "Choose a login password (at least 8 characters, empty = generate one): " password
    echo
  fi
  if [ -z "$password" ]; then
    password=$(openssl rand -base64 12) # 16 random characters
  elif [ ${#password} -lt 8 ]; then
    fail "The password needs at least 8 characters."
  fi

  # Hash the password with the tile server's own code (app/auth.py, standard library only).
  # The password goes in through stdin, so it never shows up in the process list.
  hash_code='import sys; sys.path.insert(0, sys.argv[1]); from auth import hash_password; print(hash_password(sys.stdin.read()))'
  if command -v python3 >/dev/null && python3 -c 'import hashlib; hashlib.scrypt' 2>/dev/null; then
    password_hash=$(printf '%s' "$password" | python3 -c "$hash_code" services/tile-server/app)
  else
    echo "No suitable python3 found: hashing the password inside Docker (builds the image first)."
    password_hash=$(printf '%s' "$password" |
      docker compose run --rm --no-deps -T tile-server python -c "$hash_code" /app/app)
  fi

  # Fill in .env from the example: random S3 secrets, session secret and the password hash.
  # (All values are hex, so they are safe inside sed and inside .env.)
  sed \
    -e "s|^S3_SECRET_KEY=.*|S3_SECRET_KEY=$(openssl rand -hex 24)|" \
    -e "s|^TILE_S3_SECRET_KEY=.*|TILE_S3_SECRET_KEY=$(openssl rand -hex 24)|" \
    -e "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -hex 32)|" \
    -e "s|^AUTH_PASSWORD_HASH=.*|AUTH_PASSWORD_HASH=$password_hash|" \
    .env.example >.env
  chmod 600 .env # secrets: readable by you only
  echo "Created .env with random secrets."
  # Containers still running from an earlier .env (e.g. after "forgot the password") use the
  # old S3 keys, and Compose does not notice the change. Stop them so they start with the new
  # ones. Without -v this keeps the volumes: slides, annotations and the AI model stay.
  docker compose down 2>/dev/null || true
  # shown now as well as at the end, so it is not lost if a later step fails
  echo "Login: ${username:-admin} / $password   <- note it down; only its hash is stored in .env"
fi

# -- 3. HTTPS certificate ----------------------------------------------------------
say "3/4 HTTPS certificate"
if [ -f certs/localhost.crt ] && [ -f certs/localhost.key ]; then
  echo "certs/ already has a certificate: keeping it."
else
  ./scripts/make-dev-cert.sh
fi

# -- 4. build and start ------------------------------------------------------------
say "4/4 Building and starting the containers (the first time takes several minutes)"
if ! docker compose up --build -d; then
  # most often the seed job: it downloads the test slides, so it needs a working internet connection
  fail "Starting the containers failed (see the message above). To see why, run:
         docker compose logs seed        (downloading the test slides)
         docker compose logs tile-server
       Fix the cause, then run ./start.sh again: finished steps and slides are kept."
fi

port=$(sed -n 's/^VIEWER_PORT=//p' .env)
port=${port:-3000}
url="https://localhost:$port"
username=$(sed -n 's/^AUTH_USERNAME=//p' .env) # .env may have been edited since it was created

# wait until the viewer answers (it starts once the tile server is healthy)
printf 'Waiting for %s ' "$url"
for _ in $(seq 1 120); do # up to 10 minutes
  if curl -ks -o /dev/null "$url"; then
    echo " ready."
    break
  fi
  printf '.'
  sleep 5
done
curl -ks -o /dev/null "$url" ||
  fail "The viewer did not answer in time. See what is happening with: docker compose logs -f"

say "PathoDICOM is running"
echo "  Open:      $url"
echo "             (the browser warns once about the self-signed certificate; accept it for localhost)"
echo "  Username:  ${username:-admin}"
if [ -n "$password" ]; then
  echo "  Password:  $password   <- note it down; only its hash is stored in .env"
else
  echo "  Password:  the one chosen when .env was created"
fi
echo
echo "  On the first start the AI model for 'Explain' (about 3 GB) keeps downloading in the"
echo "  background; everything else works already. Follow with: docker compose logs -f ollama-pull"
echo "  Stop with: docker compose down"
