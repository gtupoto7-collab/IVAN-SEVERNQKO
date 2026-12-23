#!/usr/bin/env python3
"""BOOMKILLSHOT-KRAKEN Multi-Agent Model Router."""

import json
import re
import sqlite3
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "router.db"
API = "http://127.0.0.1:11434"

ROLES = {
    "coder": {
        "keywords": [
            "code", "python", "javascript", "typescript",
            "html", "css", "node", "debug", "function",
            "script", "program", "код", "програма",
            "скрипт", "грешка"
        ],
        "models": ["qwen2.5-coder", "deepseek-coder", "codellama"],
        "prompt": (
            "You are KRAKEN CODER. Write correct, maintainable "
            "code. Explain how to test it. Reply in Bulgarian."
        )
    },
    "reasoner": {
        "keywords": [
            "reason", "logic", "math", "calculate", "analyze",
            "architecture", "design", "логика", "анализ",
            "математика", "архитектура"
        ],
        "models": ["deepseek-r1", "qwq", "qwen3"],
        "prompt": (
            "You are KRAKEN REASONER. Solve complex problems "
            "carefully and verify conclusions. Reply in Bulgarian."
        )
    },
    "security": {
        "keywords": [
            "security", "audit", "vulnerability", "defense",
            "hardening", "owasp", "firewall", "сигурност",
            "защита", "уязвимост", "одит"
        ],
        "models": ["qwen3", "llama3", "mistral"],
        "prompt": (
            "You are KRAKEN SECURITY. Assist with authorized "
            "defensive security, secure coding and safe labs. "
            "Reply in Bulgarian."
        )
    },
    "research": {
        "keywords": [
            "research", "compare", "explain", "summarize",
            "documentation", "проучи", "сравни", "обясни",
            "обобщи", "документация"
        ],
        "models": ["qwen3", "gemma3", "mistral"],
        "prompt": (
            "You are KRAKEN RESEARCH. Explain clearly, "
            "distinguish facts from uncertainty, and do not "
            "invent sources or claim live web access. "
            "Reply in Bulgarian."
        )
    },
    "general": {
        "keywords": [],
        "models": ["llama3", "qwen3", "gemma3", "phi3"],
        "prompt": (
            "You are BOOMKILLSHOT-KRAKEN, a helpful local "
            "AI assistant. Reply in Bulgarian."
        )
    }
}

def api(path, payload=None, timeout=120):
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")

    req = urllib.request.Request(
        API + path,
        data=data,
        headers={"Content-Type": "application/json"}
    )

    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.load(response)

def discover():
    result = api("/api/tags", timeout=10)
    return result.get("models", [])

def memory_init():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS interactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created TEXT NOT NULL,
                role TEXT NOT NULL,
                model TEXT NOT NULL,
                question TEXT NOT NULL,
                answer TEXT NOT NULL
            )
        """)

def remember(role, model, question, answer):
    with sqlite3.connect(DB) as db:
        db.execute(
            """INSERT INTO interactions
               (created, role, model, question, answer)
               VALUES (?, ?, ?, ?, ?)""",
            (
                datetime.now(timezone.utc).isoformat(),
                role, model, question, answer
            )
        )

def route(text):
    words = set(re.findall(r"[\w]+", text.lower()))
    scores = {}

    for role, config in ROLES.items():
        if role == "general":
            continue

        score = 0
        for keyword in config["keywords"]:
            if keyword in words:
                score += 1

        scores[role] = score

    best = max(scores, key=scores.get)

    if scores[best] == 0:
        return "general"

    return best

def memory_budget():
    try:
        with open("/proc/meminfo", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
    except OSError:
        pass
    return None

def candidates(role, available):
    preferences = ROLES[role]["models"]

    def rank(model):
        name = model.get("name", "").lower()
        preferred = next(
            (
                index
                for index, prefix in enumerate(preferences)
                if name.startswith(prefix)
            ),
            len(preferences)
        )
        return preferred, name

    ordered = sorted(available, key=rank)
    budget = memory_budget()

    if budget is None:
        return ordered

    # Approximate model-file-size filter, not a RAM guarantee.
    limit = int(budget * 0.75)
    fitting = [
        m for m in ordered
        if isinstance(m.get("size"), int)
        and m["size"] <= limit
    ]

    return fitting if fitting else ordered

def ask(role, question, available):
    options = candidates(role, available)

    if not options:
        raise RuntimeError("Няма инсталирани модели.")

    errors = []

    for model in options:
        name = model["name"]

        print(f"[{role.upper()}] Опит с {name}")

        try:
            result = api(
                "/api/chat",
                {
                    "model": name,
                    "stream": False,
                    "keep_alive": "0",
                    "messages": [
                        {
                            "role": "system",
                            "content": ROLES[role]["prompt"]
                        },
                        {
                            "role": "user",
                            "content": question
                        }
                    ],
                    "options": {
                        "num_ctx": 2048
                    }
                },
                timeout=300
            )

            answer = result.get(
                "message", {}
            ).get("content", "").strip()

            if not answer:
                raise RuntimeError("Празен отговор")

            remember(role, name, question, answer)
            return name, answer

        except (
            urllib.error.URLError,
            TimeoutError,
            RuntimeError,
            ValueError
        ) as exc:
            errors.append(f"{name}: {exc}")
            print(f"[FALLBACK] {name} не успя.")

    raise RuntimeError(
        "Всички модели отказаха:\n" + "\n".join(errors)
    )

def main():
    memory_init()

    print("=" * 55)
    print(" BOOMKILLSHOT-KRAKEN MULTI-AGENT ROUTER")
    print("=" * 55)

    try:
        available = discover()
    except urllib.error.URLError as exc:
        print("Ollama не отговаря:", exc)
        return

    if not available:
        print("Няма локални Ollama модели.")
        return

    print(f"\nОткрити модели: {len(available)}")

    for model in available:
        print(" +", model["name"])

    print("\nАгенти:", ", ".join(ROLES))
    print("Команди: /models /agents /auto /exit")
    print("Ръчен избор: /coder /reasoner /security /research /general")

    selected_role = None

    while True:
        try:
            text = input("\nKRAKEN > ").strip()

            if not text:
                continue

            if text == "/exit":
                break

            if text == "/models":
                available = discover()
                for model in available:
                    print(model["name"])
                continue

            if text == "/agents":
                for role in ROLES:
                    print(" +", role)
                continue

            if text == "/auto":
                selected_role = None
                print("Автоматичен routing активиран.")
                continue

            if text.startswith("/") and text[1:] in ROLES:
                selected_role = text[1:]
                print("Избран агент:", selected_role)
                continue

            role = selected_role or route(text)

            print("Маршрутизиране към:", role)

            model, answer = ask(role, text, available)

            print(f"\n[{role.upper()} | {model}]")
            print(answer)

        except (KeyboardInterrupt, EOFError):
            print("\nKRAKEN stopped.")
            break

        except Exception as exc:
            print("Грешка:", exc)

if __name__ == "__main__":
    main()
