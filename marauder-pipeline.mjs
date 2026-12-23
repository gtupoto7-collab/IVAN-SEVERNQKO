import fs from "node:fs/promises";
import path from "node:path";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const MAX_JSON_RETRIES = 2;
const MAX_PIPELINE_LOOPS = 2;

// 5 локални модела за MARAUDER-BOOMKILLSHOT QUANTIUM 3.2
const MODELS = {
  master: process.env.MODEL_MASTER || "qwen2.5:1.5b",
  reasoner: process.env.MODEL_REASONER || "deepseek-r1:1.5b",
  coder: process.env.MODEL_CODER || "qwen2.5-coder:1.5b",
  analyst: process.env.MODEL_ANALYST || "gemma2:2b", // или gemma:1b / custom tag в Ollama
  validator: process.env.MODEL_VALIDATOR || "tinyllama:1.1b",
};

const FALLBACK = {
  url: process.env.FALLBACK_API_URL || "", // напр. OpenAI-compatible /chat/completions
  key: process.env.FALLBACK_API_KEY || "",
  model: process.env.FALLBACK_MODEL || "",
};

function extractJsonObject(raw) {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Невалиден JSON от модела.");
  }
}

async function ollamaJsonStep({ role, model, system, payload, numPredict = 700, temperature = 0.2 }) {
  const messages = [
    { role: "system", content: system },
    { role: "user", content: JSON.stringify(payload) },
  ];

  let lastRaw = "";
  let lastErr = null;

  for (let attempt = 0; attempt <= MAX_JSON_RETRIES; attempt++) {
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: "json",
        keep_alive: 0, // освобождава модела веднага след стъпката
        options: {
          temperature,
          num_predict: numPredict,
          num_ctx: 2048,
        },
        messages,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[${role}/${model}] HTTP ${res.status}: ${errText}`);
    }

    const data = await res.json();
    lastRaw = data?.message?.content ?? "";

    try {
      const parsed = extractJsonObject(lastRaw);
      console.log(`[OK] ${role} (${model}) — опит ${attempt + 1}`);
      return parsed;
    } catch (err) {
      lastErr = err;
      messages.push({ role: "assistant", content: lastRaw });
      messages.push({
        role: "user",
        content: `Върни САМО валиден JSON обект без обяснения. Грешка: ${err.message}`,
      });
    }
  }

  throw new Error(`[FAIL] ${role} (${model}) не върна валиден JSON: ${lastErr?.message}\nRAW: ${lastRaw.slice(0, 400)}`);
}

async function remoteFallback(task, state) {
  if (!FALLBACK.url || !FALLBACK.model) return null;

  const headers = { "Content-Type": "application/json" };
  if (FALLBACK.key) headers.Authorization = `Bearer ${FALLBACK.key}`;

  const res = await fetch(FALLBACK.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: FALLBACK.model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: "Ти си старши архитект. Поправи провалилия се локален конвейер и върни валиден JSON с ключове: summary, files, fixes.",
        },
        {
          role: "user",
          content: JSON.stringify({ task, state }),
        },
      ],
    }),
  });

  if (!res.ok) throw new Error(`Fallback HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content ?? "";
  return extractJsonObject(content);
}

export async function runMarauderPipeline(task, contextFiles = {}) {
  const trace = {
    task,
    startedAt: new Date().toISOString(),
    models: MODELS,
    steps: {},
  };

  // 1. MASTER: дефинира договор и критерии
  trace.steps.masterBrief = await ollamaJsonStep({
    role: "MASTER_BRIEF",
    model: MODELS.master,
    temperature: 0.1,
    numPredict: 400,
    system: `Върни САМО JSON: {"goal":string,"constraints":string[],"acceptance_criteria":string[],"target_files":string[]}. Бъди кратък.`,
    payload: { task, files: Object.keys(contextFiles) },
  });

  // 2. REASONER: съставя план
  trace.steps.plan = await ollamaJsonStep({
    role: "REASONER",
    model: MODELS.reasoner,
    temperature: 0.2,
    numPredict: 600,
    system: `Върни САМО JSON: {"steps":string[],"edge_cases":string[],"risks":string[]}. Максимум 6 стъпки.`,
    payload: { brief: trace.steps.masterBrief },
  });

  let coderOut = null;
  let analystOut = null;
  let validatorOut = { pass: false, score: 0, issues: ["Not run yet"] };

  for (let loop = 1; loop <= MAX_PIPELINE_LOOPS; loop++) {
    trace.loop = loop;

    // 3. CODER: пише код/промени
    coderOut = await ollamaJsonStep({
      role: "CODER",
      model: MODELS.coder,
      temperature: 0.15,
      numPredict: 1200,
      system: `Върни САМО JSON: {"files":[{"path":string,"action":"create|update","content":string}],"notes":string}. Без markdown в content.`,
      payload: {
        brief: trace.steps.masterBrief,
        plan: trace.steps.plan,
        contextFiles,
        previousValidatorIssues: validatorOut.pass ? [] : validatorOut.issues,
      },
    });

    // 4. ANALYST: проверява за бъгове, импорти и несъответствия
    analystOut = await ollamaJsonStep({
      role: "ANALYST",
      model: MODELS.analyst,
      temperature: 0.1,
      numPredict: 600,
      system: `Върни САМО JSON: {"missing_imports":string[],"logic_bugs":string[],"security_or_perf_notes":string[]}.`,
      payload: {
        acceptance_criteria: trace.steps.masterBrief.acceptance_criteria,
        candidate: coderOut,
      },
    });

    // 5. VALIDATOR: строга оценка pass/fail
    validatorOut = await ollamaJsonStep({
      role: "VALIDATOR",
      model: MODELS.validator,
      temperature: 0.05,
      numPredict: 350,
      system: `Върни САМО JSON: {"pass":boolean,"score":number,"issues":string[]}. pass=true само ако няма критични бъгове и липсващи файлове.`,
      payload: {
        brief: trace.steps.masterBrief,
        analyst: analystOut,
        fileCount: Array.isArray(coderOut.files) ? coderOut.files.length : 0,
      },
    });

    if (validatorOut.pass) break;
  }

  trace.steps.coder = coderOut;
  trace.steps.analyst = analystOut;
  trace.steps.validator = validatorOut;

  // Опционален отдалечен fallback само при провал
  if (!validatorOut.pass && FALLBACK.url && FALLBACK.model) {
    console.log("[FALLBACK] Ескалация към отдалечен модел...");
    trace.steps.fallback = await remoteFallback(task, {
      brief: trace.steps.masterBrief,
      coder: coderOut,
      analyst: analystOut,
      validator: validatorOut,
    });
  }

  // 6. MASTER: финално решение
  trace.steps.final = await ollamaJsonStep({
    role: "MASTER_FINAL",
    model: MODELS.master,
    temperature: 0.15,
    numPredict: 500,
    system: `Върни САМО JSON: {"status":"approved|needs_fallback","summary":string,"next_commands":string[]}.`,
    payload: {
      validator: trace.steps.validator,
      fallbackUsed: Boolean(trace.steps.fallback),
      filesGenerated: (trace.steps.coder?.files || []).map((f) => f.path),
    },
  });

  trace.finishedAt = new Date().toISOString();
  return trace;
}

// CLI старт: node marauder-pipeline.mjs "Задачата ти"
if (import.meta.url === `file://${process.argv[1]}`) {
  const task = process.argv.slice(2).join(" ") || "Напиши Express middleware за rate limiting по IP.";
  const outDir = path.resolve("./marauder-runs");
  await fs.mkdir(outDir, { recursive: true });

  const result = await runMarauderPipeline(task);
  const outFile = path.join(outDir, `run-${Date.now()}.json`);
  await fs.writeFile(outFile, JSON.stringify(result, null, 2), "utf8");
  console.log(`\nГотово. Логове записани в: ${outFile}`);
}
