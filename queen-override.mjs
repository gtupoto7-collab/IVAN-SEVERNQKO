import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_RULES = {
  owner: "admiralerror",
  baseModel: "qwen2.5:1.5b",
  targetTag: "marauder-queen:local",
  parameters: {
    temperature: 0.35,
    top_p: 0.9,
    top_k: 40,
    repeat_penalty: 1.12,
    num_ctx: 2048,
    num_predict: 900,
  },
  systemRules: [
    "Ти си локалният QUEEN модул на admiralerror (RED SOFTWARE TEAM / BOOMKILLSHOT-KRAKEN).",
    "Отговаряй директно, технически и без излишни уводни клишета.",
    "Приоритизирай локални решения, еднокомандни shell блокове и нисък RAM разход.",
    "Не предлагай платени SaaS абонаменти, освен ако изрично не е поискан fallback.",
    "Пази стриктно JSON контрактите, когато конвейерът изисква структуриран изход.",
  ],
};

export async function loadOrInitRules(rulesPath = "./queen-rules.json") {
  const resolved = path.resolve(rulesPath);
  try {
    const raw = await fs.readFile(resolved, "utf8");
    const parsed = JSON.parse(raw);
    return {
      rulesPath: resolved,
      created: false,
      rules: {
        ...DEFAULT_RULES,
        ...parsed,
        parameters: { ...DEFAULT_RULES.parameters, ...(parsed?.parameters || {}) },
        systemRules: Array.isArray(parsed?.systemRules) && parsed.systemRules.length
          ? parsed.systemRules
          : DEFAULT_RULES.systemRules,
      },
    };
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
    await fs.writeFile(resolved, JSON.stringify(DEFAULT_RULES, null, 2), "utf8");
    return { rulesPath: resolved, created: true, rules: DEFAULT_RULES };
  }
}

export function buildModelfile(rules) {
  const systemBlock = rules.systemRules.map((line) => `- ${line}`).join("\n");
  const escapedSystem = systemBlock.replace(/"""/g, '\\"\\"\\"');

  const lines = [
    `FROM ${rules.baseModel}`,
    `SYSTEM """`,
    `Локален QUEEN профил за ${rules.owner}. Фабричните параметри са презаписани локално:`,
    escapedSystem,
    `"""`,
  ];

  const p = rules.parameters || {};
  if (typeof p.temperature === "number") lines.push(`PARAMETER temperature ${p.temperature}`);
  if (typeof p.top_p === "number") lines.push(`PARAMETER top_p ${p.top_p}`);
  if (typeof p.top_k === "number") lines.push(`PARAMETER top_k ${p.top_k}`);
  if (typeof p.repeat_penalty === "number") lines.push(`PARAMETER repeat_penalty ${p.repeat_penalty}`);
  if (typeof p.num_ctx === "number") lines.push(`PARAMETER num_ctx ${p.num_ctx}`);
  if (typeof p.num_predict === "number") lines.push(`PARAMETER num_predict ${p.num_predict}`);

  return `${lines.join("\n")}\n`;
}

export async function applyQueenOverride(options = {}) {
  const { rules, rulesPath, created } = await loadOrInitRules(options.rulesPath || "./queen-rules.json");

  if (options.baseModel) rules.baseModel = options.baseModel;
  if (options.targetTag) rules.targetTag = options.targetTag;

  const modelfileContent = buildModelfile(rules);
  const modelfilePath = path.resolve(options.modelfilePath || "./Modelfile.queen-local");
  await fs.writeFile(modelfilePath, modelfileContent, "utf8");

  let buildOutput = null;
  if (options.build !== false) {
    const { stdout, stderr } = await execFileAsync("ollama", ["create", rules.targetTag, "-f", modelfilePath], {
      maxBuffer: 10 * 1024 * 1024,
    });
    buildOutput = { stdout: stdout.trim(), stderr: stderr.trim() };
  }

  return {
    rulesPath,
    rulesCreated: created,
    modelfilePath,
    baseModel: rules.baseModel,
    targetTag: rules.targetTag,
    buildOutput,
  };
}

function parseArgs(argv) {
  const opts = { build: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-build") opts.build = false;
    else if (a === "--base" && argv[i + 1]) opts.baseModel = argv[++i];
    else if (a.startsWith("--base=")) opts.baseModel = a.slice("--base=".length);
    else if (a === "--tag" && argv[i + 1]) opts.targetTag = argv[++i];
    else if (a.startsWith("--tag=")) opts.targetTag = a.slice("--tag=".length);
    else if (a === "--rules" && argv[i + 1]) opts.rulesPath = argv[++i];
    else if (a.startsWith("--rules=")) opts.rulesPath = a.slice("--rules=".length);
  }
  return opts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  const res = await applyQueenOverride(opts);
  console.log(`Правила: ${res.rulesPath}${res.rulesCreated ? " (създаден нов шаблон)" : ""}`);
  console.log(`Modelfile: ${res.modelfilePath}`);
  console.log(`База: ${res.baseModel} -> Локален таг: ${res.targetTag}`);
  if (res.buildOutput) {
    if (res.buildOutput.stdout) console.log(res.buildOutput.stdout);
    if (res.buildOutput.stderr) console.error(res.buildOutput.stderr);
  }
}
