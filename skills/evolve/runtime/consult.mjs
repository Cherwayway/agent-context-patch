import { join, relative } from "node:path";
import { commitFiles, readMaybe, withMutation } from "./mutation.mjs";

import { serializeRule } from "./apply.mjs";
import { renderRule } from "./select.mjs";
import { isIdentifier, sha256Text } from "./text.mjs";
import { MATERIAL_USE_ACTIONS } from "./workspace.mjs";

export const MAX_MATERIAL_RULES = 3;

/**
 * Record which rules a task actually used (`consulted`) and which relevant
 * rules it failed to read (`missed`). Counters live in rule frontmatter so
 * the weekly review can rank, merge, and retire by real use.
 */
export async function recordConsultation({ workspaceRoot, consulted = [], missed = [], material = [], today, taskRef, action } = {}) {
  const failures = [];
  const allConsulted = [...new Set([...consulted, ...material])];
  const materialTargets = [...new Set(material.length > 0 ? material : consulted)];
  if (material.length > 0 && (taskRef === undefined || action === undefined)) {
    failures.push("--material requires both --task-ref and --action");
  }
  if (taskRef !== undefined || action !== undefined) {
    if (!isIdentifier(taskRef) || !MATERIAL_USE_ACTIONS.includes(action) || !materialTargets.length) {
      failures.push("material use requires a safe identifier taskRef, an allowed action, and 1-3 rule ids");
    } else if (materialTargets.length > MAX_MATERIAL_RULES) {
      failures.push(`material use accepts at most ${MAX_MATERIAL_RULES} decisive rule ids (got ${materialTargets.length}); pass full readback in --consulted and 1-${MAX_MATERIAL_RULES} decisive ids in --material`);
    }
  }
  for (const id of [...consulted, ...missed, ...material]) if (!isIdentifier(id)) failures.push(`invalid rule id: ${id}`);
  if (failures.length > 0) return { status: "failed", reason: "invalid_ids", details: failures };
  return withMutation(workspaceRoot, { today }, async workspace => {

  const byId = new Map(workspace.rules.map((rule) => [rule.id, rule]));
  const unknown = [...new Set([...allConsulted, ...missed])].filter((id) => !byId.has(id));
  const updated = [];
  for (const id of allConsulted) {
    const rule = byId.get(id);
    if (!rule) continue;
    rule.consulted += 1;
    rule.last_consulted = workspace.today;
    updated.push(rule);
  }
  for (const id of new Set(missed)) {
    const rule = byId.get(id);
    if (!rule) continue;
    rule.missed += 1;
    if (!updated.includes(rule)) updated.push(rule);
  }
  const changes = updated.map(rule => ({ target: relative(workspace.workspaceRoot, rule.path), after: serializeRule(rule) }));
  if (taskRef !== undefined) {
    const target = `.agent-context/reports/material-use-${workspace.today}.json`;
    const previous = JSON.parse((await readMaybe(join(workspace.workspaceRoot, target))) ?? "[]");
    if (!Array.isArray(previous) || previous.length > 1000) return { status: "failed", reason: "invalid_material_use_report" };
    for (const id of materialTargets) {
      const rule = byId.get(id);
      if (!rule) continue;
      const entry = { taskRef, ruleId: id, ruleHash: sha256Text(renderRule(rule)), action, evidenceType: "self_report" };
      if (!previous.some(item => JSON.stringify(item) === JSON.stringify(entry))) previous.push(entry);
    }
    if (previous.length > 1000) return { status: "blocked", reason: "material_use_report_full" };
    changes.push({ target, after: `${JSON.stringify(previous, null, 2)}\n` });
  }
  const committed = await commitFiles(workspace, changes);
  if (committed.status !== "ok") return committed;
  const result = {
    status: "ok",
    consulted: allConsulted.filter((id) => byId.has(id)),
    missed: [...new Set(missed)].filter((id) => byId.has(id)),
    unknown,
  };
  return { ...result, receipt: formatConsultReceipt(result) };
  });
}

export function formatConsultReceipt({ consulted = [], missed = [], unknown = [] }) {
  const fields = [`consulted=${consulted.length === 0 ? "none" : consulted.join(",")}`];
  if (missed.length > 0) fields.push(`missed=${missed.join(",")}`);
  if (unknown.length > 0) fields.push(`unknown=${unknown.join(",")}`);
  return `Context use: ${fields.join("; ")}.`;
}
