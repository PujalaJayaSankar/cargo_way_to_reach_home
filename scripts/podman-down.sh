#!/usr/bin/env bash
# Stop the Cargo app and MongoDB containers. Data stays in the volume cargo-mongo-data.
set -euo pipefail

PODMAN="${PODMAN:-podman}"
if ! command -v "$PODMAN" >/dev/null 2>&1; then
  PODMAN="/c/Users/$USERNAME/AppData/Local/Programs/Podman/podman.exe"
fi

"$PODMAN" rm -f --ignore cargo-app cargo-mongo
