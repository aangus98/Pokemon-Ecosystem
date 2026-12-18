/** Operator CLI for Phase II.5.4 mechanics conversion.
 *
 *   targets
 *   init      <archive> <extraction.json> <reconciliation.json> <conversion.json> --by <proposer>   (never overwrites)
 *   mechanics <archive> <extraction.json> <reconciliation.json> <conversion.json>
 *   plan      <archive> <extraction.json> <reconciliation.json> <conversion.json>
 *   open      <archive> <extraction.json> <reconciliation.json> <conversion.json>                  (exit 2 while items remain)
 *   approve   <archive> <extraction.json> <reconciliation.json> <conversion.json> <proposal-id> --by <approver> [--note <text>]
 *   reject    <archive> <extraction.json> <reconciliation.json> <conversion.json> <proposal-id> --by <approver> [--note <text>]
 *
 * These files hold private campaign history. Keep them in the gitignored archive. */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { loadLegacyReconciliation } from "../legacy-reconciliation.js";
import { listMechanicsTargets, loadMechanicsConversion, parseMechanicsConversion, proposalDigest, reconciliationDigest } from "../legacy-mechanics.js";

function parse(args: string[]) {
  const positional: string[] = [], flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const value = args[++i];
    if (value === undefined || flags.has(arg.slice(2))) throw new Error(`Missing or repeated value for ${arg}.`);
    flags.set(arg.slice(2), value);
  }
  return { positional, flags };
}

try {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parse(rest);
  const allowed: Record<string, string[]> = { targets: [], init: ["by"], mechanics: [], plan: [], open: [], approve: ["by", "note"], reject: ["by", "note"] };
  if (!command || !allowed[command]) throw new Error("Commands: targets, init, mechanics, plan, open, approve, reject.");
  for (const key of flags.keys()) if (!allowed[command]!.includes(key)) throw new Error(`Unknown option --${key}.`);
  if (command === "targets") {
    for (const t of listMechanicsTargets())
      console.log(`${t.pattern}  [${t.subject}, ${t.status}${t.phase ? ` in ${t.phase}` : ""}]  ${t.min}–${t.max}  ${t.description}`);
  } else {
    const [archive, extraction, reconciliation, conversion, ...more] = positional;
    if (!archive || !extraction || !reconciliation || !conversion) throw new Error("Usage: <command> <archive> <extraction.json> <reconciliation.json> <conversion.json>");
    const decide = command === "approve" || command === "reject";
    if (more.length !== (decide ? 1 : 0)) throw new Error(decide ? "Name exactly one proposal to decide." : "Unexpected arguments.");
    if (command === "init") {
      if (!flags.get("by")) throw new Error("init requires --by <proposer>.");
      const history = loadLegacyReconciliation(archive, extraction, reconciliation);
      const file = { version: 1, campaign: history.campaign, reconciliationSha256: reconciliationDigest(readFileSync(reconciliation)),
        proposedBy: flags.get("by"), proposals: [], approvals: [] };
      writeFileSync(conversion, `${JSON.stringify(file, null, 2)}\n`, { flag: "wx" });
      console.log(JSON.stringify({ status: "created", campaign: file.campaign, reconciliationSha256: file.reconciliationSha256 }));
    } else if (decide) {
      const by = flags.get("by");
      if (!by) throw new Error(`${command} requires --by <approver>.`);
      const plan = loadMechanicsConversion(archive, extraction, reconciliation, conversion);
      const proposal = plan.proposals.find(p => p.id === more[0]);
      if (!proposal) throw new Error("Unknown proposal.");
      if (proposal.status === "approved" || proposal.status === "rejected") throw new Error(`Proposal ${proposal.id} is already ${proposal.status}.`);
      const raw = JSON.parse(readFileSync(conversion, "utf8"));
      const parsed = parseMechanicsConversion(raw);
      const current = parsed.proposals.find(p => p.id === proposal.id)!;
      const approval = { proposalId: current.id, decision: command === "approve" ? "approved" : "rejected", decidedBy: by,
        proposalSha256: proposalDigest(current), ...(flags.has("note") && { note: flags.get("note") }) };
      raw.approvals = [...(raw.approvals as { proposalId: string }[]).filter(a => a.proposalId !== current.id), approval];
      parseMechanicsConversion(raw);
      const tmp = `${conversion}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { flag: "w" });
      renameSync(tmp, conversion);
      console.log(JSON.stringify({ status: approval.decision, proposalId: current.id, proposalSha256: approval.proposalSha256 }));
    } else {
      const plan = loadMechanicsConversion(archive, extraction, reconciliation, conversion);
      if (command === "mechanics") {
        for (const m of plan.archive) {
          const ps = plan.proposals.filter(p => p.mechanicIds.includes(m.id));
          console.log(`${m.id}  ${m.subjectId} [${m.subjectKind}]  “${m.text}”  ← ${m.passageIds.join(", ")}`);
          for (const p of ps) console.log(`    ${p.id}: ${p.kind === "convert" ? `${p.target} = ${p.value} (${p.method})` : "archive only"}  [${p.status}]`);
        }
      } else if (command === "plan") {
        console.log(JSON.stringify({ status: plan.status, campaign: plan.campaign, mechanics: plan.archive.length,
          applicable: plan.applicable, deferred: plan.deferred, archivedOnly: plan.archivedOnly, open: plan.open.length }, null, 2));
      } else {
        for (const o of plan.open) console.log(`${o.kind}  ${o.proposalId ?? "—"}  ${o.mechanicIds.join(", ")}  ${o.detail}`);
        console.log(`\n${plan.open.length} item(s) awaiting review.`);
        if (plan.open.length) process.exitCode = 2;
      }
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Mechanics conversion command failed.");
  process.exitCode = 1;
}
