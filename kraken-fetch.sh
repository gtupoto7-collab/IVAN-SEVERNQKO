#!/usr/bin/env bash
set -euo pipefail

TARGET_FILE="${1:-}"
CMD="${2:-}"
MAX_TRIES="${MAX_TRIES:-10}"
SLEEP_SEC="${SLEEP_SEC:-5}"

if [[ -z "$TARGET_FILE" || -z "$CMD" ]]; then
  echo "Upotreba: $0 <pat_do_fail> '<komanda_za_izpalnenie>'"
  exit 2
fi

echo "[AUDIT] user=$(id -un) uid=$(id -u) host=$(hostname) ip=$(hostname -I | xargs || true)"
echo "[TARGET] $TARGET_FILE | max_tries=$MAX_TRIES"

for ((i=1; i<=MAX_TRIES; i++)); do
  echo "[TRY $i/$MAX_TRIES] Izpalnyavam: $CMD"
  if bash -lc "$CMD"; then
    if [[ -s "$TARGET_FILE" ]]; then
      echo "[OK] Failat e nalichen i ne e prazen: $TARGET_FILE"
      sha256sum "$TARGET_FILE" || true
      exit 0
    fi
  fi
  echo "[WAIT] Oshte nyama validen fail, chakame ${SLEEP_SEC}s..."
  sleep "$SLEEP_SEC"
done

echo "[FAIL] Ne uspyah da dokaram $TARGET_FILE sled $MAX_TRIES opita."
exit 1
