import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { runGlavenKraken } from "./glavenkraken-112.mjs";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const BASE_MODEL = process.env.BENCH_BASE_MODEL || "marauder-queen:local";

async function runSingleModel(task) {
  const t0 = performance.now();
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: BASE_MODEL,
      stream: false,
      keep_alive: 0,
      options: { temperature: 0.2, num_ctx: 2048, num_predict: 600 },
      messages: [
        { role: "system", content: "Отговаряй кратко и технически с план и код." },
        { role: "user", content: task },
      ],
    }),
  });
  const elapsedMs = Math.round(performance.now() - t0);
  if (!res.ok) {
    return { ok: false, elapsedMs, error: `HTTP ${res.status}`, chars: 0 };
  }
  const data = await res.json();
  const content = data?.message?.content ?? "";
  return {
    ok: content.trim().length > 0,
    elapsedMs,
    chars: content.length,
    hasCodeBlock: /```/.test(content),
  };
}

async function runPipelineBench(task) {
  const t0 = performance.now();
  try {
    const result = await runGlavenKraken(task, { topRoles: 4, useHeavyFallback: false });
    const elapsedMs = Math.round(performance.now() - t0);
    const finalText = result?.finalSynthesis?.content ?? "";
    const jsonStepsOk = (result?.outputs || []).filter((o) => {
      try {
        const clean = String(o.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        const s = clean.indexOf("{");
        const e = clean.lastIndexOf("}");
        if (s === -1 || e === -1) return false;
        JSON.parse(clean.slice(s, e + 1));
        return true;
      } catch {
        return false;
      }
    }).length;

    return {
      ok: finalText.trim().length > 0,
      elapsedMs,
      chars: finalText.length,
      rolesUsed: (result?.activeRoles || []).map((r) => r.id),
      contextFiles: (result?.contextFiles || []).map((f) => f.path),
      jsonStepsOk,
      totalSteps: (result?.outputs || []).length,
    };
  } catch (err) {
    return { ok: false, elapsedMs: Math.round(performance.now() - t0), error: err.message };
  }
}

const tasks = [
  "Напиши Express rate-limit middleware по IP с JSON отговор при 429.",
  "Провери рисковете при валидация на входни пътища в Node.js и дай кратък фикс.",
];

const report = {
  createdAt: new Date().toISOString(),
  baseModel: BASE_MODEL,
  results: [],
};

for (const task of tasks) {
  console.log(`\n[BENCH] Задача: ${task}`);
  const single = await runSingleModel(task);
  const pipeline = await runPipelineBench(task);
  report.results.push({ task, single, pipeline });

  console.table([
    { mode: `single (${BASE_MODEL})`, ok: single.ok, ms: single.elapsedMs, chars: single.chars, extra: single.error || "" },
    { mode: "glavenkraken-112", ok: pipeline.ok, ms: pipeline.elapsedMs, chars: pipeline.chars, extra: pipeline.error || `json:${pipeline.jsonStepsOk}/${pipeline.totalSteps}` },
  ]);
}

const outDir = path.resolve("./kraken-runs");
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `bench-${Date.now()}.json`);
await fs.writeFile(outFile, JSON.stringify(report, null, 2), "utf8");
console.log(`\nЗаписан бенчмарк: ${outFile}`);
