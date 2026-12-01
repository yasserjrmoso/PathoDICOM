#!/usr/bin/env sh
# Self-signed TLS certificate for https://localhost (local use only).
# Browsers warn once because no trusted authority signed it; accept it for localhost.
# For a trusted local certificate use mkcert instead; in production use a real
# certificate (e.g. Let's Encrypt) at the ingress / load balancer.
set -eu
cd "$(dirname "$0")/.."
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -keyout certs/localhost.key -out certs/localhost.crt
chmod 600 certs/localhost.key
echo "Wrote certs/localhost.crt and certs/localhost.key"
