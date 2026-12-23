#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f kraken-routing.json ]; then
    echo "Missing kraken-routing.json"
    exit 1
fi

python3 -m json.tool kraken-routing.json >/dev/null
python3 -m py_compile core/quantium_router.py

echo "=== QUANTIUM ROUTER V4 ==="
echo "RAM:"
free -h

echo "OLLAMA:"
ollama list

python3 core/quantium_router.py
