import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { tokenize } from "./kraken-index.mjs";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const EMBED_MODEL = process.env.EMBED_MODEL || "nomic-embed-text:latest";
const DATA_DIR = process.env.KRAKEN_KB_DIR || path.join(process.env.HOME || "/tmp", "kraken-kb-data");

const EXTS = new Set([".md", ".txt", ".mjs", ".js", ".ts", ".py", ".json", ".html", ".css", ".sh", ".log"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", "kraken-runs"]);

function sha1(input) {
  return crypto.createHash("sha1").update(input).digest("hex");
}

function chunkText(text, maxChars = 1200, overlap = 180) {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const chunks = [];
  let i = 0;
  while (i < clean.length) {
    const end = Math.min(clean.length, i + maxChars);
    chunks.push(clean.slice(i, end));
    if (end >= clean.length) break;
    i = Math.max(0, end - overlap);
  }
  return chunks;
}

async function embedBatch(texts) {
  const out = [];
  for (const t of texts) {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, input: t.slice(0, 4000), keep_alive: 0 }),
    });
    if (!res.ok) throw new Error(`EMBED HTTP ${res.status}: ${await res.text()}`);
    const data = await res.json();
    out.push(data?.embeddings?.[0] || []);
  }
  return out;
}

async function* walkFiles(rootDir, maxFiles) {
  let count = 0;
  const stack = [rootDir];
  while (stack.length && count < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (count >= maxFiles) break;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full);
      } else if (e.isFile() && EXTS.has(path.extname(e.name).toLowerCase())) {
        count++;
        yield full;
      }
    }
  }
}

export async function ingestCorpus(corpusDir, { maxFiles = 500, maxFileBytes = 512 * 1024, embed = false } = {}) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const manifestPath = path.join(DATA_DIR, "manifest.json");
  const chunksPath = path.join(DATA_DIR, "chunks.jsonl");

  let manifest = {};
  try { manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")); } catch {}

  let addedChunks = 0;
  let skippedFiles = 0;
  const lines = [];

  for await (const file of walkFiles(path.resolve(corpusDir), maxFiles)) {
    let stat;
    try { stat = await fs.stat(file); } catch { continue; }
    if (stat.size > maxFileBytes) { skippedFiles++; continue; }

    const sig = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (manifest[file] === sig) { skippedFiles++; continue; }

    let content = "";
    try { content = await fs.readFile(file, "utf8"); } catch { continue; }

    const chunks = chunkText(content);
    const vecs = embed ? await embedBatch(chunks) : [];

    chunks.forEach((text, idx) => {
      const rec = {
        id: sha1(`${file}#${idx}`),
        file,
        chunk: idx,
        tokens: tokenize(text).slice(0, 120),
        vec: vecs[idx] || null,
        preview: text.replace(/\s+/g, " ").slice(0, 260),
      };
      lines.push(JSON.stringify(rec));
      addedChunks++;
    });

    manifest[file] = sig;
  }

  if (lines.length) await fs.appendFile(chunksPath, lines.join("\n") + "\n", "utf8");
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  return { dataDir: DATA_DIR, addedChunks, skippedFiles, trackedFiles: Object.keys(manifest).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const embed = args.includes("--embed");
  const corpusDir = args.find((a) => !a.startsWith("--")) || "/mnt/c/Users/gtupo/BOOMKILLSHOT-KRAKEN";
  const maxFiles = Number(process.env.KB_MAX_FILES || 500);
  const res = await ingestCorpus(corpusDir, { maxFiles, embed });
  console.log(JSON.stringify(res, null, 2));
}
