import fs from "node:fs";
import { execFileSync } from "node:child_process";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const PRIMARY_MODEL = process.env.KRAKEN_MASTER_MODEL || "marauder-queen:local";
const FALLBACK_MODEL = process.env.KRAKEN_FALLBACK_MODEL || "qwen2.5:1.5b";

function ensureQueenLocalModel() {
  const modelfile = "Modelfile.queen-local";
  if (!fs.existsSync(modelfile)) return false;
  let content = fs.readFileSync(modelfile, "utf8");
  if (/^\s*FROM\s+marauder-queen(?::latest)?\s*$/im.test(content)) {
    content = content.replace(/^\s*FROM\s+marauder-queen(?::latest)?\s*$/gim, `FROM ${FALLBACK_MODEL}`);
    fs.writeFileSync(modelfile, content, "utf8");
  }
  try {
    execFileSync("ollama", ["create", PRIMARY_MODEL, "-f", modelfile], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

async function chatOnce(model, prompt) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: 0,
      options: { num_ctx: 2048 },
      messages: [{ role: "user", content: prompt }]
    })
  });
  return { status: res.status, text: await res.text() };
}

const prompt = process.argv.slice(2).join(" ") || "Отговори с OK и една дума.";
let attempt = await chatOnce(PRIMARY_MODEL, prompt);

if (attempt.status === 404) {
  ensureQueenLocalModel();
  attempt = await chatOnce(PRIMARY_MODEL, prompt);
}

if (attempt.status === 404) {
  attempt = await chatOnce(FALLBACK_MODEL, prompt);
  console.log(JSON.stringify({ usedModel: FALLBACK_MODEL, fallbackFrom: PRIMARY_MODEL, status: attempt.status, body: attempt.text.slice(0, 300) }, null, 2));
} else {
  console.log(JSON.stringify({ usedModel: PRIMARY_MODEL, status: attempt.status, body: attempt.text.slice(0, 300) }, null, 2));
}
