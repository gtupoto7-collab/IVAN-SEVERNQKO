#!/usr/bin/env python3
import json
import sqlite3
import urllib.request
import urllib.error
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "kraken.db"
API = "http://127.0.0.1:11434"

def request(path, payload=None):
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API + path,
        data=data,
        headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=600) as r:
        return json.load(r)

def models():
    result = request("/api/tags")
    return result.get("models", [])

def init_db():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS memory (
                id INTEGER PRIMARY KEY,
                created TEXT,
                role TEXT,
                content TEXT
            )
        """)

def remember(role, content):
    with sqlite3.connect(DB) as db:
        db.execute(
            "INSERT INTO memory(created,role,content) VALUES(?,?,?)",
            (
                datetime.now(timezone.utc).isoformat(),
                role,
                content
            )
        )

def history():
    with sqlite3.connect(DB) as db:
        rows = db.execute(
            "SELECT role,content FROM memory "
            "ORDER BY id DESC LIMIT 12"
        ).fetchall()
    return [
        {"role": role, "content": content}
        for role, content in reversed(rows)
    ]

def select_model(available):
    if not available:
        raise RuntimeError("Няма инсталирани Ollama модели")

    names = [m["name"] for m in available]
    print("\nНалични модели:")
    for i, name in enumerate(names, 1):
        print(f"{i}. {name}")

    choice = input(
        "\nИзбери номер или Enter за първия: "
    ).strip()

    if not choice:
        return names[0]

    try:
        index = int(choice) - 1
        if 0 <= index < len(names):
            return names[index]
    except ValueError:
        pass

    print("Невалиден избор. Използвам първия модел.")
    return names[0]

def chat(model, prompt):
    messages = [
        {
            "role": "system",
            "content": (
                "You are BOOMKILLSHOT-KRAKEN, "
                "a local AI orchestration assistant. "
                "Answer in Bulgarian. "
                "Do not claim to execute tools you cannot access. "
                "Prioritize authorized defensive security."
            )
        }
    ]
    messages.extend(history())
    messages.append({"role": "user", "content": prompt})

    result = request("/api/chat", {
        "model": model,
        "messages": messages,
        "stream": False
    })

    answer = result.get("message", {}).get("content", "")
    remember("user", prompt)
    remember("assistant", answer)
    return answer

def main():
    init_db()
    print("=" * 48)
    print(" BOOMKILLSHOT-KRAKEN | LOCAL AI CORE")
    print("=" * 48)

    try:
        available = models()
        model = select_model(available)
    except (urllib.error.URLError, RuntimeError) as e:
        print("Ollama проблем:", e)
        print("Провери с: ollama list")
        return

    print("\nАктивен модел:", model)
    print("Команди: /models /switch /exit")

    while True:
        try:
            prompt = input("\nKRAKEN > ").strip()
            if not prompt:
                continue
            if prompt == "/exit":
                break
            if prompt == "/models":
                for m in models():
                    print(m["name"])
                continue
            if prompt == "/switch":
                model = select_model(models())
                continue

            answer = chat(model, prompt)
            print("\nKRAKEN:", answer)

        except (KeyboardInterrupt, EOFError):
            break
        except Exception as e:
            print("Грешка:", e)

if __name__ == "__main__":
    main()
