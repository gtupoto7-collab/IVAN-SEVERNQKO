import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const GATE_COST_USD_PER_1K_SHOTS = 0.015;

export function parseSimpleCircuit(qasmText = "") {
  const lines = String(qasmText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let qubits = 2;
  const ops = [];
  for (const line of lines) {
    const qMatch = line.match(/qreg\s+\w+\[(\d+)\]|qubit\[(\d+)\]/i);
    if (qMatch) qubits = Math.max(qubits, Number(qMatch[1] || qMatch[2]));
    const hMatch = line.match(/^h\s+q\[(\d+)\];?$/i);
    if (hMatch) ops.push({ gate: "H", target: Number(hMatch[1]) });
    const xMatch = line.match(/^x\s+q\[(\d+)\];?$/i);
    if (xMatch) ops.push({ gate: "X", target: Number(xMatch[1]) });
    const cxMatch = line.match(/^cx\s+q\[(\d+)\],q\[(\d+)\];?$/i);
    if (cxMatch) ops.push({ gate: "CX", control: Number(cxMatch[1]), target: Number(cxMatch[2]) });
  }
  return { qubits: Math.min(Math.max(qubits, 1), 4), ops };
}

export function simulateStatevector(qubits, ops, shots = 256) {
  const dim = 1 << qubits;
  const re = new Array(dim).fill(0);
  const im = new Array(dim).fill(0);
  re[0] = 1;

  for (const op of ops) {
    if (op.gate === "X") {
      const mask = 1 << op.target;
      for (let i = 0; i < dim; i++) {
        if ((i & mask) === 0) {
          const j = i | mask;
          [re[i], re[j]] = [re[j], re[i]];
          [im[i], im[j]] = [im[j], im[i]];
        }
      }
    } else if (op.gate === "H") {
      const mask = 1 << op.target;
      const inv = 1 / Math.SQRT2;
      for (let i = 0; i < dim; i++) {
        if ((i & mask) === 0) {
          const j = i | mask;
          const r0 = re[i], i0 = im[i], r1 = re[j], i1 = im[j];
          re[i] = (r0 + r1) * inv; im[i] = (i0 + i1) * inv;
          re[j] = (r0 - r1) * inv; im[j] = (i0 - i1) * inv;
        }
      }
    } else if (op.gate === "CX") {
      const cMask = 1 << op.control;
      const tMask = 1 << op.target;
      for (let i = 0; i < dim; i++) {
        if ((i & cMask) !== 0 && (i & tMask) === 0) {
          const j = i | tMask;
          [re[i], re[j]] = [re[j], re[i]];
          [im[i], im[j]] = [im[j], im[i]];
        }
      }
    }
  }

  const probs = re.map((r, i) => r * r + im[i] * im[i]);
  const counts = {};
  for (let s = 0; s < shots; s++) {
    let r = Math.random(), acc = 0, pick = dim - 1;
    for (let i = 0; i < dim; i++) {
      acc += probs[i];
      if (r <= acc) { pick = i; break; }
    }
    const key = pick.toString(2).padStart(qubits, "0");
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

export async function dryRunQuantumJob({ qasm = "h q[0]; cx q[0],q[1];", shots = 256, maxShots = 1024, maxUsd = 1.0, provider = "local-sim" }) {
  if (shots > maxShots) throw new Error(`SHOTS_EXCEEDED: ${shots} > ${maxShots}`);
  const estimatedUsd = Number(((shots / 1000) * GATE_COST_USD_PER_1K_SHOTS * (1 + 0.05)).toFixed(4));
  if (provider !== "local-sim" && estimatedUsd > maxUsd) {
    throw new Error(`BUDGET_EXCEEDED: $${estimatedUsd} > $${maxUsd}`);
  }

  const circuit = parseSimpleCircuit(qasm);
  const counts = simulateStatevector(circuit.qubits, circuit.ops, shots);
  const jobId = `qsim-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
  const outDir = path.resolve("data/audit-logs/quantum");
  await fs.mkdir(outDir, { recursive: true });

  const report = {
    jobId,
    createdAt: new Date().toISOString(),
    provider,
    mode: provider === "local-sim" ? "local-simulator" : "dry-run-gated",
    requiresHumanApproval: provider !== "local-sim",
    shots,
    estimatedUsd,
    circuit,
    counts
  };
  const file = path.join(outDir, `${jobId}.json`);
  await fs.writeFile(file, JSON.stringify(report, null, 2) + "\n", "utf8");
  return { file, report };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const shots = Number(process.env.Q_SHOTS || 256);
  const { file, report } = await dryRunQuantumJob({ shots });
  console.log(JSON.stringify({ file, jobId: report.jobId, counts: report.counts }, null, 2));
}
