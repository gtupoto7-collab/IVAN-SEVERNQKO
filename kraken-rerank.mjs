import { KrakenTfIdfIndex } from "./kraken-index.mjs";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const EMBED_MODEL = process.env.EMBED_MODEL || "nomic-embed-text:latest";

export async function embedText(input) {
  const res = await fetch(`${OLLAMA_URL}/api/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: EMBED_MODEL,
      input: String(input || "").slice(0, 4000),
      keep_alive: 0,
    }),
  });
  if (!res.ok) throw new Error(`EMBED HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data?.embeddings?.[0] || [];
}

export function cosineSimilarity(a, b) {
  if (!a?.length || a.length !== b?.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA && normB ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
}

export async function hybridSearch(indexPath, query, { kind = null, topK = 5, candidates = 8 } = {}) {
  const index = await KrakenTfIdfIndex.load(indexPath);
  const hits = index.search(query, { kind, topK: candidates });
  if (!hits.length) return [];

  const qVec = await embedText(query);
  const rescored = [];

  for (const h of hits) {
    const docText = `${h.title} ${h.meta?.domain || ""} ${h.meta?.mode || ""} ${h.preview || ""}`;
    const dVec = await embedText(docText);
    const vecSim = cosineSimilarity(qVec, dVec);
    const hybridScore = Number((h.score * 0.55 + vecSim * 0.45).toFixed(4));
    rescored.push({ ...h, vecSim: Number(vecSim.toFixed(4)), hybridScore });
  }

  rescored.sort((a, b) => b.hybridScore - a.hybridScore);
  return rescored.slice(0, topK);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const query = process.argv.slice(2).join(" ") || "express security rate limit";
  const out = await hybridSearch("./kraken-index.json", query, { topK: 5, candidates: 8 });
  for (const r of out) {
    console.log(`[hybrid=${r.hybridScore} tfidf=${r.score} vec=${r.vecSim}] (${r.kind}) ${r.title}`);
  }
}
