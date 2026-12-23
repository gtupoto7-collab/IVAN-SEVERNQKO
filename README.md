# BOOMKILLSHOT-KRAKEN-LRBKS-AI

Local LLM orchestration and role-routing workspace (`GLAVENKRAKEN` / `LRBKS-001`..`LRBKS-112`) for authorized security assessments, defensive code review, and local Ollama model management.

## Scope & Safety
- Designed strictly for **authorized penetration testing**, lab environments, and defensive auditing with explicit written scope.
- Does not include exploit payloads, credential harvesting, or unauthorized data exfiltration workflows.
- Uses sequential model loading (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE=0`) for low-RAM WSL setups.

## Modules
- `glavenkraken-112.mjs`: 112-role catalog, domain filtering, `--check-models`, and `moondream:latest` vision hook.
- `queen-override.mjs`: Local `Modelfile` profile generator (`marauder-queen:local`).
- `kraken-index.mjs`: Zero-model TF-IDF + keyword index for roles and project files.
