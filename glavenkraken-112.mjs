import fs from "node:fs/promises";
import path from "node:path";
import { buildKrakenIndex, KrakenTfIdfIndex } from "./kraken-index.mjs";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const GLAVENKRAKEN = "marauder-queen:local";
const INDEX_CACHE_PATH = path.resolve("./kraken-index.json");

const POOL = {
  kraken: "marauder-queen:local",
  quantium: "marauder-boomkillshot-quantium:3.2",
  coderLite: "marauder-coder-lite:latest",
  fast1gb: "marauder-1gb:latest",
  qwen15b: "qwen2.5:1.5b",
  vision: "moondream:latest",
  heavyCoder: "marauder-auto-coder:latest",
  heavy7b: "qwen2.5:7b",
};

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

const DOMAINS = [
  "architecture", "backend", "frontend", "security", "devops",
  "database", "testing", "seo", "performance", "ux", "debugging", "docs",
];
const MODES = [
  "planner", "builder", "auditor", "optimizer", "critic",
  "patcher", "verifier", "integrator", "packager", "relayer",
];

export const ROSTER_112 = Array.from({ length: 112 }, (_, idx) => {
  const id = `LRBKS-${String(idx + 1).padStart(3, "0")}`;
  const domain = DOMAINS[idx % DOMAINS.length];
  const mode = MODES[Math.floor(idx / DOMAINS.length) % MODES.length];

  let model = POOL.fast1gb;
  if (idx === 0) model = GLAVENKRAKEN;
  else if (domain === "security" || domain === "debugging") model = POOL.qwen15b;
  else if (domain === "backend" || domain === "frontend" || mode === "patcher") model = POOL.coderLite;
  else if (mode === "auditor" || mode === "verifier") model = POOL.quantium;

  return {
    id,
    name: `${domain}_${mode}`,
    domain,
    mode,
    model,
    num_ctx: 2048,
    num_predict: 500,
    temperature: mode === "verifier" || mode === "auditor" ? 0.1 : 0.25,
  };
});

export function filterRosterByDomain(domainsInput, roster = ROSTER_112) {
  if (!domainsInput) return roster;

  const requested = (Array.isArray(domainsInput) ? domainsInput : String(domainsInput).split(","))
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

  if (!requested.length) return roster;

  const invalid = requested.filter((d) => !DOMAINS.includes(d));
  if (invalid.length) {
    throw new Error(
      `Невалиден домейн: ${invalid.join(", ")}. Налични домейни: ${DOMAINS.join(", ")}`
    );
  }

  return roster.filter((role) => requested.includes(role.domain));
}

async function getOrBuildIndex(rootDir, roster, rebuildIndex = false) {
  if (!rebuildIndex) {
    try {
      return await KrakenTfIdfIndex.load(INDEX_CACHE_PATH);
    } catch {
      // пада към свежо индексиране
    }
  }
  const index = await buildKrakenIndex({ rootDir, roster });
  try {
    await index.save(INDEX_CACHE_PATH);
  } catch {
    // игнорираме грешка при запис на кеш
  }
  return index;
}

async function loadTopContextFiles(fileHits, rootDir, maxCharsPerFile = 2500) {
  const contextFiles = [];
  for (const hit of fileHits) {
    const fullPath = hit.path || path.resolve(rootDir, hit.title);
    const rel = path.relative(rootDir, fullPath);
    if (rel === "kraken-index.json" || rel.startsWith("kraken-runs")) continue;
    try {
      const content = await fs.readFile(fullPath, "utf8");
      contextFiles.push({
        path: rel || hit.title,
        score: hit.score,
        matchedTerms: hit.matchedTerms,
        snippet: content.slice(0, maxCharsPerFile),
      });
    } catch {
      // пропускаме недостъпен файл
    }
  }
  return contextFiles;
}

export async function selectRolesAndContext(
  task,
  { limit = 5, domainFilter = null, hasVision = false, rootDir = process.cwd(), rebuildIndex = false } = {}
) {
  const pool = filterRosterByDomain(domainFilter);
  const byId = new Map(pool.map((r) => [r.id, r]));
  const index = await getOrBuildIndex(rootDir, pool, rebuildIndex);

  const query = hasVision ? `${task} ux frontend ui screenshot` : task;
  const domainList = domainFilter
    ? String(domainFilter).split(",").map((d) => d.trim().toLowerCase()).filter(Boolean)
    : [];

  const roleHits = domainList.length
    ? domainList.flatMap((d) => index.search(query, { kind: "role", domain: d, topK: limit }))
    : index.search(query, { kind: "role", topK: limit * 2 });

  const leader = pool.find((r) => r.id === "LRBKS-001") || pool[0];
  const selected = leader ? [leader] : [];

  for (const hit of roleHits) {
    if (selected.length >= limit) break;
    const role = byId.get(hit.id);
    if (role && !selected.some((s) => s.id === role.id)) {
      selected.push(role);
    }
  }

  for (let i = 0; selected.length < limit && i < pool.length; i++) {
    const candidate = pool[(i * 17) % pool.length];
    if (!selected.some((s) => s.id === candidate.id)) selected.push(candidate);
  }

  const rawFileHits = index.search(query, { kind: "file", topK: 8 }).filter(
    (h) => h.title !== "kraken-index.json" && !h.title.startsWith("kraken-runs")
  );
  const contextFiles = await loadTopContextFiles(rawFileHits.slice(0, 3), rootDir);

  return { activeRoles: selected, contextFiles, indexDocs: index.docs.length };
}

export async function exportRosterJson(outPath = "./roster-112.json", options = {}) {
  const roles = filterRosterByDomain(options.domains, options.roster ?? ROSTER_112);
  const resolved = path.resolve(outPath);

  const byDomain = roles.reduce((acc, role) => {
    acc[role.domain] = (acc[role.domain] || 0) + 1;
    return acc;
  }, {});

  const payload = {
    orchestrator: GLAVENKRAKEN,
    exportedAt: new Date().toISOString(),
    totalCatalogSize: ROSTER_112.length,
    filters: {
      domains: options.domains ? String(options.domains).split(",").map((d) => d.trim().toLowerCase()).filter(Boolean) : [],
    },
    count: roles.length,
    countsByDomain: byDomain,
    roles,
  };

  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, JSON.stringify(payload, null, 2), "utf8");
  return { outFile: resolved, count: roles.length, payload };
}

function normalizeModelTag(name) {
  const clean = String(name || "").trim().toLowerCase();
  if (!clean) return "";
  return clean.includes(":") ? clean : `${clean}:latest`;
}

async function loadRosterForCheck(rosterPath = "./roster-112.json") {
  const resolved = path.resolve(rosterPath);
  try {
    const raw = await fs.readFile(resolved, "utf8");
    const parsed = JSON.parse(raw);
    const roles = Array.isArray(parsed) ? parsed : parsed?.roles;
    if (!Array.isArray(roles) || !roles.length) throw new Error("Няма roles.");
    return { source: resolved, usedFallbackCatalog: false, roles };
  } catch {
    return { source: "ROSTER_112 (in-memory)", usedFallbackCatalog: true, roles: ROSTER_112 };
  }
}

async function fetchOllamaInstalledModels() {
  const res = await fetch(`${OLLAMA_URL}/api/tags`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const models = Array.isArray(data?.models) ? data.models : [];
  return new Set(models.map((m) => normalizeModelTag(m?.name || m?.model)).filter(Boolean));
}

export async function checkRosterModels(options = {}) {
  const { source, usedFallbackCatalog, roles } = await loadRosterForCheck(options.rosterPath);
  const filteredRoles = filterRosterByDomain(options.domains, roles);
  const installedSet = await fetchOllamaInstalledModels();

  const usageByModel = new Map();
  for (const role of filteredRoles) {
    const tag = normalizeModelTag(role?.model);
    if (tag) usageByModel.set(tag, (usageByModel.get(tag) || 0) + 1);
  }

  const required = [...usageByModel.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const present = required.filter(([model]) => installedSet.has(model)).map(([model, roleCount]) => ({ model, roleCount }));
  const missing = required.filter(([model]) => !installedSet.has(model)).map(([model, roleCount]) => ({ model, roleCount }));
  const unusedInstalled = [...installedSet].filter((tag) => !usageByModel.has(tag)).sort();

  return { source, usedFallbackCatalog, rolesChecked: filteredRoles.length, requiredCount: required.length, present, missing, unusedInstalled };
}

export function detectImagePaths(task, explicitImages = []) {
  const candidates = [];
  const rawList = Array.isArray(explicitImages) ? explicitImages : [explicitImages];
  for (const entry of rawList) {
    if (typeof entry === "string" && entry.trim()) candidates.push(...entry.split(","));
  }
  const regexMatches = String(task || "").match(/(?:[A-Za-z]:\\|\/|\.{1,2}\/)?[\w./\\:-]+\.(?:png|jpe?g|webp|gif|bmp)/gi) || [];
  candidates.push(...regexMatches);
  const unique = [...new Set(candidates.map((p) => p.trim().replace(/^["']|["']$/g, "")).filter(Boolean))];
  return unique.filter((p) => IMAGE_EXTENSIONS.has(path.extname(p).toLowerCase()));
}

async function encodeImagesToBase64(imagePaths) {
  const encoded = [];
  const missing = [];
  for (const rawPath of imagePaths) {
    const resolved = path.resolve(rawPath);
    try {
      const buffer = await fs.readFile(resolved);
      encoded.push({ path: resolved, base64: buffer.toString("base64") });
    } catch (err) {
      if (err?.code === "ENOENT") {
        missing.push(resolved);
        console.warn(`[WARN] Липсва изображение, пропускам: ${resolved}`);
      } else {
        throw err;
      }
    }
  }
  return { encoded, missing };
}

async function runVisionStage(task, imagePaths) {
  const { encoded: loadedImages, missing: missingImages } = await encodeImagesToBase64(imagePaths);
  if (!loadedImages.length) return { stage: null, missingImages };

  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: POOL.vision,
      stream: false,
      keep_alive: 0,
      options: { temperature: 0.15, num_ctx: 2048, num_predict: 450 },
      messages: [
        { role: "system", content: "Ти си VISION модул на GLAVENKRAKEN (moondream:latest). Опиши текста, UI елементите и грешките." },
        { role: "user", content: `Задача: ${task}`, images: loadedImages.map((img) => img.base64) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`VISION HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return {
    stage: { role: "LRBKS-VISION", name: "vision_inspector", model: POOL.vision, images: loadedImages.map((i) => i.path), content: data?.message?.content ?? "" },
    missingImages,
  };
}

async function callOllamaRole(role, messages, allowHeavy = false) {
  const model = allowHeavy ? POOL.heavy7b : role.model;
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: 0,
      options: { temperature: role.temperature, num_ctx: role.num_ctx, num_predict: role.num_predict },
      messages,
    }),
  });
  if (!res.ok) throw new Error(`${role.id} (${model}) HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return { role: role.id, name: role.name, model, content: data?.message?.content ?? "" };
}

export async function runGlavenKraken(
  task,
  { topRoles = 4, useHeavyFallback = false, domainFilter = null, images = [], rebuildIndex = false } = {}
) {
  const rootDir = path.resolve(".");
  const detectedImages = detectImagePaths(task, images);
  const { stage: visionStage, missingImages } = detectedImages.length
    ? await runVisionStage(task, detectedImages)
    : { stage: null, missingImages: [] };

  const { activeRoles, contextFiles, indexDocs } = await selectRolesAndContext(task, {
    limit: topRoles,
    domainFilter,
    hasVision: Boolean(visionStage),
    rootDir,
    rebuildIndex,
  });

  const outputs = [];
  if (visionStage) outputs.push(visionStage);

  const plan = await callOllamaRole(activeRoles[0], [
    { role: "system", content: "Ти си GLAVENKRAKEN. Дай кратък JSON план: {goal, subtasks:[string], files:[string]}." },
    { role: "user", content: JSON.stringify({ task, contextFiles, vision: visionStage?.content || null }) },
  ]);
  outputs.push(plan);

  for (const role of activeRoles.slice(1)) {
    const out = await callOllamaRole(role, [
      { role: "system", content: `Роля ${role.id} (${role.name}). Върни кратък технически JSON/код без излишен текст.` },
      {
        role: "user",
        content: JSON.stringify({
          task,
          contextFiles: contextFiles.map((f) => ({ path: f.path, snippet: f.snippet.slice(0, 1000) })),
          vision: visionStage?.content?.slice(0, 800) || null,
          plan: plan.content,
          prev: outputs.at(-1)?.content?.slice(0, 1200),
        }),
      },
    ]);
    outputs.push(out);
  }

  let heavy = null;
  if (useHeavyFallback) {
    heavy = await callOllamaRole(activeRoles[0], [
      { role: "system", content: "Финална корекция на кода и архитектурата." },
      { role: "user", content: JSON.stringify({ task, contextFiles, vision: visionStage?.content || null, outputs }) },
    ], true);
  }

  const finalSynthesis = await callOllamaRole(activeRoles[0], [
    { role: "system", content: "Ти си GLAVENKRAKEN. Обедини резултатите в ясен финален отговор и списък с команди." },
    {
      role: "user",
      content: JSON.stringify({
        task,
        indexDocs,
        contextFiles: contextFiles.map((f) => f.path),
        visionActivated: Boolean(visionStage),
        activeRoles: activeRoles.map((r) => r.id),
        outputs,
        heavy,
      }),
    },
  ]);

  return {
    rosterSize: ROSTER_112.length,
    indexDocs,
    contextFiles: contextFiles.map((f) => ({ path: f.path, score: f.score, matchedTerms: f.matchedTerms })),
    visionActivated: Boolean(visionStage),
    detectedImages,
    missingImages,
    activeRoles,
    outputs,
    heavy,
    finalSynthesis,
  };
}

function pushImages(target, value) {
  for (const item of String(value || "").split(",")) {
    const trimmed = item.trim();
    if (trimmed) target.push(trimmed);
  }
}

function parseCliArgs(argv) {
  const flags = { images: [] };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--export") flags.exportRoster = true;
    else if (arg === "--check-models") flags.checkModels = true;
    else if (arg === "--rebuild-index") flags.rebuildIndex = true;
    else if (arg === "--domain" && argv[i + 1]) flags.domain = argv[++i];
    else if (arg.startsWith("--domain=")) flags.domain = arg.slice("--domain=".length);
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg.startsWith("--out=")) flags.out = arg.slice("--out=".length);
    else if (arg === "--roster" && argv[i + 1]) flags.roster = argv[++i];
    else if (arg.startsWith("--roster=")) flags.roster = arg.slice("--roster=".length);
    else if ((arg === "--image" || arg === "--images") && argv[i + 1]) pushImages(flags.images, argv[++i]);
    else if (arg.startsWith("--image=")) pushImages(flags.images, arg.slice("--image=".length));
    else if (arg.startsWith("--images=")) pushImages(flags.images, arg.slice("--images=".length));
    else positional.push(arg);
  }
  return { flags, positional };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags, positional } = parseCliArgs(process.argv.slice(2));

  if (flags.checkModels) {
    const report = await checkRosterModels({ rosterPath: flags.roster || "./roster-112.json", domains: flags.domain });
    console.log(`Източник: ${report.source} | Роли: ${report.rolesChecked} | Модели: ${report.requiredCount}`);
    for (const item of report.present) console.log(`  [OK] ${item.model} (${item.roleCount} роли)`);
    for (const item of report.missing) console.log(`  [MISSING] ${item.model} (${item.roleCount} роли)`);
    process.exit(report.missing.length ? 1 : 0);
  }

  if (flags.exportRoster) {
    const { outFile, count, payload } = await exportRosterJson(flags.out || "./roster-112.json", { domains: flags.domain });
    console.log(`Експортирани роли: ${count} / ${payload.totalCatalogSize} -> ${outFile}`);
    process.exit(0);
  }

  const task = positional.join(" ") || "Направи healthcheck endpoint за Node/Express.";
  const useHeavyFallback = process.env.HEAVY_FALLBACK === "1";
  const outDir = path.resolve("./kraken-runs");
  await fs.mkdir(outDir, { recursive: true });
  const result = await runGlavenKraken(task, {
    topRoles: 4,
    useHeavyFallback,
    domainFilter: flags.domain || null,
    images: flags.images,
    rebuildIndex: Boolean(flags.rebuildIndex),
  });
  const file = path.join(outDir, `kraken-${Date.now()}.json`);
  await fs.writeFile(file, JSON.stringify(result, null, 2), "utf8");
  console.log(`Документи в индекс: ${result.indexDocs} | Контекст файлове: ${result.contextFiles.map((f) => f.path).join(", ") || "няма"}`);
  console.log(`Активни роли: ${result.activeRoles.map((r) => r.id).join(", ")} | Логове: ${file}`);
}
