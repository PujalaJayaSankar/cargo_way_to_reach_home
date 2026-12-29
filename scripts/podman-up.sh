#!/usr/bin/env bash
# Start the Cargo app and MongoDB locally with Podman.
# Usage: bash scripts/podman-up.sh
set -euo pipefail

# Podman is not always on PATH in Git Bash. Add the default Windows install path.
PODMAN="${PODMAN:-podman}"
if ! command -v "$PODMAN" >/dev/null 2>&1; then
  PODMAN="/c/Users/$USERNAME/AppData/Local/Programs/Podman/podman.exe"
fi
if ! "$PODMAN" --version >/dev/null 2>&1; then
  echo "Podman is not found. Install Podman Desktop or add podman.exe to PATH." >&2
  exit 1
fi

cd "$(dirname "$0")/.."

echo "1/5 Start the Podman Linux machine if it is stopped..."
"$PODMAN" machine start >/dev/null 2>&1 || true

echo "2/5 Create the network and the data volume if they are missing..."
"$PODMAN" network exists cargo-net >/dev/null 2>&1 || "$PODMAN" network create cargo-net >/dev/null
"$PODMAN" volume exists cargo-mongo-data >/dev/null 2>&1 || "$PODMAN" volume create cargo-mongo-data >/dev/null

echo "3/5 Build the app image..."
"$PODMAN" build -t localhost/cargo-app:local -f Containerfile .

echo "4/5 Start MongoDB..."
"$PODMAN" rm -f --ignore cargo-mongo >/dev/null 2>&1 || true
"$PODMAN" run -d --name cargo-mongo --network cargo-net --network-alias mongo \
  -v cargo-mongo-data:/data/db docker.io/library/mongo:7 >/dev/null

echo "5/5 Start the app..."
"$PODMAN" rm -f --ignore cargo-app >/dev/null 2>&1 || true
"$PODMAN" run -d --name cargo-app --network cargo-net -p 3000:3000 \
  -e PORT=3000 \
  -e MONGODB_URL=mongodb://mongo:27017/cargo \
  -e NODE_ENV=development \
  -e ADMIN_PHONE=+917995807245 \
  -e ADMIN_NAME=Rafi \
  -e JWT_SECRET=local-dev-secret-change-me \
  -e ESTIMATE_SECRET=local-dev-estimate-secret \
  -e SEED_ON_START=true \
  -e SCHEDULER_ENABLED=true \
  localhost/cargo-app:local >/dev/null

echo
echo "App: http://localhost:3000/"
echo "Customer: http://localhost:3000/customer/"
echo "Driver:   http://localhost:3000/driver/"
echo "Admin:    http://localhost:3000/admin/"
echo "Health:   http://localhost:3000/api/v1/health"
echo
echo "The first start can take about 20 seconds. Check logs: podman logs -f cargo-app"
echo "Stop with: bash scripts/podman-down.sh"
