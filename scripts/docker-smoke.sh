#!/usr/bin/env sh
# Start docker-compose.yaml with prebuilt images and check that the stack actually serves traffic:
# migrations and seed applied, API ready, Swagger hidden, web reaching the API through the network.
#
# Usage: SERVER_IMAGE=... WEB_IMAGE=... sh scripts/docker-smoke.sh
# Used by .github/workflows/docker.yml; runs locally with Docker and a POSIX shell.
set -eu

: "${SERVER_IMAGE:?set SERVER_IMAGE}"
: "${WEB_IMAGE:?set WEB_IMAGE}"

project="flowy-smoke-${GITHUB_RUN_ID:-local}-$$"
override="$(mktemp)"
# Published ports are dropped (`!reset`) so concurrent runs and local services do not collide.
cat > "$override" <<EOF
services:
    flowy-server:
        image: ${SERVER_IMAGE}
        ports: !reset []
        environment:
            APP_SECRET: smoke-test-secret
            WEBAUTHN_RP_ID: localhost
    flowy-web:
        image: ${WEB_IMAGE}
        ports: !reset []
EOF

compose() {
    docker compose -p "$project" -f docker-compose.yaml -f "$override" "$@"
}

cleanup() {
    status=$?
    if [ "$status" -ne 0 ]; then
        echo "--- smoke test failed, container logs:" >&2
        compose logs --no-color --tail 100 >&2 || true
    fi
    compose down -v --remove-orphans >/dev/null 2>&1 || true
    rm -f "$override"
    exit "$status"
}
trap cleanup EXIT

# --pull missing: fetches Postgres on a fresh runner but never replaces the locally built images.
compose up -d --no-build --pull missing --wait --wait-timeout 180

check() {
    label="$1"
    shift
    if output=$("$@" 2>&1); then
        echo "ok   $label"
    else
        echo "FAIL $label" >&2
        echo "$output" >&2
        return 1
    fi
}

check "server /health/ready (database reachable)" compose exec -T flowy-server wget -qO- http://127.0.0.1:4000/health/ready
check "server /version" compose exec -T flowy-server wget -qO- http://127.0.0.1:4000/version
check "server seeded the instance configuration" sh -c "docker compose -p '$project' -f docker-compose.yaml -f '$override' logs flowy-server | grep -q 'Seeding completed'"
check "web /health" compose exec -T flowy-web wget -qO- http://127.0.0.1:3000/health
check "web -> server through the compose network" compose exec -T flowy-web wget -qO- http://flowy-server:4000/health
check "web renders the login page" compose exec -T flowy-web wget -qO- http://127.0.0.1:3000/auth/login
# Swagger must not be mounted in a production image.
check "server hides /api in production" sh -c "! docker compose -p '$project' -f docker-compose.yaml -f '$override' exec -T flowy-server wget -qO- http://127.0.0.1:4000/api"

echo "Smoke test passed."
