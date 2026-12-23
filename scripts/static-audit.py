import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "audit-logs"
OUT_DIR.mkdir(parents=True, exist_ok=True)

def run_cmd(args: list[str]) -> dict:
    proc = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, check=False)
    return {
        "cmd": args,
        "returncode": proc.returncode,
        "stdout": proc.stdout[-4000:],
        "stderr": proc.stderr[-2000:],
    }

report = {
    "createdAt": datetime.now(UTC).isoformat(),
    "ruff": run_cmd([sys.executable, "-m", "ruff", "check", "core", "--exclude", ".venv-verify"]),
    "bandit": run_cmd([sys.executable, "-m", "bandit", "-r", "core", "-ll", "-f", "json"]),
}

out_file = OUT_DIR / f"static-audit-{int(datetime.now(UTC).timestamp())}.json"
out_file.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"Audit written: {out_file}")
