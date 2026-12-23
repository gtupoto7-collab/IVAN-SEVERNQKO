#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ollama >/dev/null 2>&1; then
    echo "ERROR: Ollama не е инсталиран."
    exit 1
fi

if ! ollama list >/dev/null 2>&1; then
    echo "Ollama не отговаря."
    echo "Стартирай Ollama сървъра и опитай отново."
    exit 1
fi

python3 core/router.py
