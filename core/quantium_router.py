#!/usr/bin/env python3
"""MARAUDER-BOOMKILLSHOT QUANTIUM 3.2 ROUTER V4."""

import json
import re
import time
import uuid
import urllib.request
import urllib.error
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "kraken-routing.json"
AUDIT_DIR = ROOT / "data" / "audit-logs"
OLLAMA_API = "http://127.0.0.1:11434"

ROLE_PROMPTS = {
    "KRAKEN-MASTER":
        "Plan the task and coordinate the workflow.",
    "KRAKEN-REASONER":
        "Analyze requirements and identify logical issues.",
    "KRAKEN-CODER":
        "Produce correct and maintainable code.",
    "KRAKEN-VALIDATOR":
        "Validate outputs and identify errors.",
    "KRAKEN-SECURITY":
        "Perform authorized defensive security review.",
    "KRAKEN-AUDITOR":
        "Review code quality and potential defects.",
    "KRAKEN-FORENSICS":
        "Analyze provided logs and explain findings.",
    "KRAKEN-THREAT-INTEL":
        "Analyze provided threat intelligence evidence.",
    "KRAKEN-DEFENDER":
        "Recommend safe defensive improvements."
}

def now():
    return datetime.now(timezone.utc).isoformat()

def load_config():
    with open(CONFIG_PATH, encoding="utf-8") as f:
        config = json.load(f)

    required = ["runtime", "roles", "routes", "fallbackChain"]

    for key in required:
        if key not in config:
            raise ValueError(f"Missing config key: {key}")

    return config

def ollama_request(path, payload=None, timeout=300):
    data = None

    if payload is not None:
        data = json.dumps(payload).encode("utf-8")

    req = urllib.request.Request(
        OLLAMA_API + path,
        data=data,
        headers={"Content-Type": "application/json"}
    )

    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.load(response)

def installed_models():
    result = ollama_request("/api/tags", timeout=10)
    return {
        model["name"]
        for model in result.get("models", [])
    }

def choose_route(text, config):
    lower = text.lower()

    for route in config["routes"]:
        if any(
            keyword.lower() in lower
            for keyword in route["matchAny"]
        ):
            return route["intent"], route["chain"]

    return "fallback", config["fallbackChain"]

def audit(event):
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)

    path = AUDIT_DIR / (
        datetime.now(timezone.utc).strftime("%Y-%m-%d")
        + ".jsonl"
    )

    with open(path, "a", encoding="utf-8") as f:
        f.write(
            json.dumps(event, ensure_ascii=False) + "\n"
        )

def call_agent(role, model, prompt, runtime):
    started = time.perf_counter()

    result = ollama_request(
        "/api/chat",
        {
            "model": model,
            "stream": False,
            "keep_alive": runtime["keepAlive"],
            "format": "json",
            "options": {
                "num_ctx": runtime["defaultNumCtx"],
                "temperature": 0.2
            },
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "You are " + role + ". "
                        + ROLE_PROMPTS.get(role, "")
                        + " Return a JSON object containing "
                        + "'summary', 'evidence', 'confidence', "
                        + "'recommendations'. "
                        + "Never invent evidence. "
                        + "Reply in Bulgarian."
                    )
                },
                {
                    "role": "user",
                    "content": prompt
                }
            ]
        }
    )

    raw = result.get("message", {}).get("content", "")
    parsed = json.loads(raw)

    if not isinstance(parsed, dict):
        raise ValueError("Agent returned non-object JSON")

    return {
        "role": role,
        "model": model,
        "output": parsed,
        "seconds": round(time.perf_counter() - started, 2)
    }

def run_task(task, config):
    runtime = config["runtime"]
    intent, chain = choose_route(task, config)

    chain = chain[:runtime["maxRolesPerRun"]]
    installed = installed_models()

    task_id = uuid.uuid4().hex[:12]

    print("\nTASK:", task_id)
    print("INTENT:", intent)
    print("CHAIN:", " -> ".join(chain))

    audit({
        "time": now(),
        "task_id": task_id,
        "event": "task_started",
        "intent": intent,
        "chain": chain
    })

    context = {"original_task": task}
    results = []

    for role in chain:
        model = config["roles"].get(role)

        if model == "deterministic-json":
            output = {
                "summary": "Deterministic report",
                "evidence": results,
                "confidence": 1.0,
                "recommendations": []
            }

            result = {
                "role": role,
                "model": "deterministic-json",
                "output": output,
                "seconds": 0
            }

        else:
            if model not in installed:
                alternatives = [
                    m for m in config["roles"].values()
                    if m in installed
                ]

                if not alternatives:
                    raise RuntimeError(
                        "No available Ollama models"
                    )

                model = alternatives[0]

            prompt = json.dumps(
                context,
                ensure_ascii=False
            )[-runtime["maxContextChars"]:]

            result = call_agent(
                role, model, prompt, runtime
            )

        results.append(result)

        context[role] = result["output"]

        audit({
            "time": now(),
            "task_id": task_id,
            "event": "agent_completed",
            "role": role,
            "model": result["model"],
            "seconds": result["seconds"],
            "output": result["output"]
        })

        print(
            f"[OK] {role} | "
            f"{result['model']} | "
            f"{result['seconds']}s"
        )

    audit({
        "time": now(),
        "task_id": task_id,
        "event": "task_completed",
        "steps": len(results)
    })

    return results[-1]["output"]

def main():
    config = load_config()

    print("=" * 60)
    print(" MARAUDER-BOOMKILLSHOT QUANTIUM ROUTER V4")
    print("=" * 60)

    while True:
        try:
            task = input("\nKRAKEN > ").strip()

            if not task:
                continue

            if task == "/exit":
                break

            if task == "/models":
                for model in sorted(installed_models()):
                    print("+", model)
                continue

            result = run_task(task, config)

            print("\n=== FINAL RESULT ===")
            print(
                json.dumps(
                    result,
                    ensure_ascii=False,
                    indent=2
                )
            )

        except (KeyboardInterrupt, EOFError):
            break

        except Exception as exc:
            print("ERROR:", exc)

if __name__ == "__main__":
    main()
