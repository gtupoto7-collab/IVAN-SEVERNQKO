import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_EXTS = new Set([
  ".mjs", ".js", ".ts", ".jsx", ".tsx", ".json", ".md", ".txt", ".sh", ".html", ".css",
]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", "kraken-runs", "marauder-runs", "dist", "build", ".next",
]);
const STOPWORDS_BG_EN = new Set([
  "и", "в", "на", "за", "от", "до", "с", "със", "по", "при", "че", "да", "не", "е", "са",
  "the", "and", "or", "for", "to", "of", "in", "on", "at", "is", "are", "with", "from", "by",
]);

export function tokenize(text) {
  const clean = String(text || "")
    .toLowerCase()
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^a-z0-9а-яё_-]+/gi, " ");
  return clean
    .split(/\s+/)
    .map((t) => t.replace(/^[-_]+|[-_]+$/g, ""))
    .filter((t) => t.length >= 2 && !STOPWORDS_BG_EN.has(t));
}

function buildTfMap(tokens) {
  const counts = new Map();
  for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
  const total = tokens.length || 1;
  const tf = new Map();
  for (const [term, count] of counts.entries()) tf.set(term, count / total);
  return tf;
}

async function collectFiles(rootDir, maxFiles = 200) {
  const found = [];
  async function walk(current) {
    if (found.length >= maxFiles) return;
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found.length >= maxFiles) return;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile() && DEFAULT_EXTS.has(path.extname(entry.name).toLowerCase())) {
        found.push(full);
      }
    }
  }
  await walk(rootDir);
  return found;
}

export class KrakenTfIdfIndex {
  constructor() {
    this.docs = [];
    this.df = new Map();
    this.builtAt = null;
  }

  addDocument({ id, kind, title, text, filePath = "", meta = {} }) {
    this.docs.push({
      id,
      kind,
      title,
      path: filePath,
      meta,
      tf: buildTfMap(tokenize(text)),
      norm: 0,
      textPreview: String(text || "").replace(/\s+/g, " ").trim().slice(0, 220),
    });
  }

  finalize() {
    this.df.clear();
    for (const doc of this.docs) {
      for (const term of doc.tf.keys()) this.df.set(term, (this.df.get(term) || 0) + 1);
    }
    const N = this.docs.length || 1;
    for (const doc of this.docs) {
      let sumSq = 0;
      for (const [term, tfVal] of doc.tf.entries()) {
        const w = tfVal * (Math.log((N + 1) / ((this.df.get(term) || 0) + 1)) + 1);
        doc.tf.set(term, w);
        sumSq += w * w;
      }
      doc.norm = Math.sqrt(sumSq) || 1;
    }
    this.builtAt = new Date().toISOString();
    return this;
  }

  search(query, { kind = null, topK = 5, domain = null } = {}) {
    const qTokens = tokenize(query);
    if (!qTokens.length) return [];
    const qTf = buildTfMap(qTokens);
    const N = this.docs.length || 1;
    const qWeights = new Map();
    let qNormSq = 0;
    for (const [term, tfVal] of qTf.entries()) {
      const w = tfVal * (Math.log((N + 1) / ((this.df.get(term) || 0) + 1)) + 1);
      qWeights.set(term, w);
      qNormSq += w * w;
    }
    const qNorm = Math.sqrt(qNormSq) || 1;
    const querySet = new Set(qTokens);
    const scored = [];

    for (const doc of this.docs) {
      if (kind && doc.kind !== kind) continue;
      if (domain && doc.meta?.domain !== domain) continue;
      let dot = 0;
      const matched = [];
      for (const [term, qW] of qWeights.entries()) {
        const dW = doc.tf.get(term);
        if (dW) { dot += qW * dW; matched.push(term); }
      }
      const titleLower = `${doc.title} ${doc.meta?.domain || ""} ${doc.meta?.mode || ""}`.toLowerCase();
      let keywordHits = 0;
      for (const t of querySet) if (titleLower.includes(t)) keywordHits++;
      const score = dot / (doc.norm * qNorm) + keywordHits * 0.08;
      if (score > 0) {
        scored.push({
          id: doc.id, kind: doc.kind, title: doc.title, path: doc.path,
          meta: doc.meta, score: Number(score.toFixed(4)), matchedTerms: matched.slice(0, 8),
          preview: doc.textPreview,
        });
      }
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  async save(filePath) {
    const resolved = path.resolve(filePath);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, JSON.stringify({
      builtAt: this.builtAt,
      docCount: this.docs.length,
      df: Object.fromEntries(this.df.entries()),
      docs: this.docs.map((d) => ({ ...d, tf: undefined, weights: Object.fromEntries(d.tf.entries()) })),
    }), "utf8");
    return resolved;
  }

  static async load(filePath) {
    const parsed = JSON.parse(await fs.readFile(path.resolve(filePath), "utf8"));
    const idx = new KrakenTfIdfIndex();
    idx.builtAt = parsed.builtAt || null;
    idx.df = new Map(Object.entries(parsed.df || {}));
    idx.docs = (parsed.docs || []).map((d) => ({
      id: d.id, kind: d.kind, title: d.title, path: d.path, meta: d.meta || {},
      norm: d.norm || 1, textPreview: d.textPreview || "", tf: new Map(Object.entries(d.weights || {})),
    }));
    return idx;
  }
}

export async function buildKrakenIndex({ rootDir, roster = [], maxFiles = 150, maxBytesPerFile = 64 * 1024 }) {
  const index = new KrakenTfIdfIndex();
  for (const role of roster) {
    index.addDocument({
      id: role.id, kind: "role", title: `${role.id} ${role.name}`,
      meta: { domain: role.domain, mode: role.mode, model: role.model },
      text: `${role.id} ${role.name} domain:${role.domain} mode:${role.mode} model:${role.model}`,
    });
  }
  for (const file of await collectFiles(rootDir, maxFiles)) {
    try {
      const stat = await fs.stat(file);
      if (stat.size > maxBytesPerFile) continue;
      const rel = path.relative(rootDir, file);
      index.addDocument({ id: `file:${rel}`, kind: "file", title: rel, filePath: file, text: `${rel}\n${await fs.readFile(file, "utf8")}` });
    } catch {}
  }
  return index.finalize();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let domain = null, savePath = null;
  const queryParts = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--domain" && args[i + 1]) domain = args[++i];
    else if (a.startsWith("--domain=")) domain = a.slice("--domain=".length);
    else if (a === "--save" && args[i + 1]) savePath = args[++i];
    else if (a.startsWith("--save=")) savePath = a.slice("--save=".length);
    else queryParts.push(a);
  }
  let roster = [];
  try { roster = (await import("./glavenkraken-112.mjs")).ROSTER_112 || []; } catch {}
  const rootDir = "/mnt/c/Users/gtupo/BOOMKILLSHOT-KRAKEN";
  const index = await buildKrakenIndex({ rootDir, roster });
  if (savePath) console.log(`Индексът е записан в: ${await index.save(savePath)} (${index.docs.length} документа)`);
  const query = queryParts.join(" ") || "express rate limit security middleware";
  const hits = index.search(query, { domain, topK: 6 });
  console.log(`Заявка: "${query}" | Документи: ${index.docs.length}`);
  for (const h of hits) console.log(`  [${h.score}] (${h.kind}) ${h.title} -> terms: ${h.matchedTerms.join(", ")}`);
}
