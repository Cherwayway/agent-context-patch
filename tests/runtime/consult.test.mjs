import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import { loadWorkspace, MAX_MATERIAL_RULES, recordConsultation } from "../../skills/evolve/runtime/index.mjs";
import { createWorkspace, rule, seed, TODAY } from "./helpers.mjs";

test("recordConsultation bumps counters in rule frontmatter and reports unknown ids", async () => {
  const { root, dispose } = await createWorkspace();
  try {
    await seed(root, "p-1", [{ op: "add", rule: rule("used") }, { op: "add", rule: rule("skipped") }]);
    const result = await recordConsultation({ workspaceRoot: root, consulted: ["used", "used"], missed: ["skipped", "ghost"], today: TODAY });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.consulted, ["used"]);
    assert.deepEqual(result.missed, ["skipped"]);
    assert.deepEqual(result.unknown, ["ghost"]);
    assert.equal(result.receipt, "Context use: consulted=used; missed=skipped; unknown=ghost.");

    await recordConsultation({ workspaceRoot: root, consulted: ["used"], today: "2026-09-15" });
    const workspace = await loadWorkspace(root);
    const used = workspace.rules.find((entry) => entry.id === "used");
    const skipped = workspace.rules.find((entry) => entry.id === "skipped");
    assert.deepEqual([used.consulted, used.last_consulted, used.missed], [2, "2026-09-15", 0]);
    assert.deepEqual([skipped.consulted, skipped.last_consulted, skipped.missed], [0, null, 1]);
    assert.equal(used.body, "Body for used.", "rewriting frontmatter keeps the body intact");

    const invalid = await recordConsultation({ workspaceRoot: root, consulted: ["Bad Id"] });
    assert.deepEqual([invalid.status, invalid.reason], ["failed", "invalid_ids"]);
    const empty = await recordConsultation({ workspaceRoot: root, today: TODAY });
    assert.equal(empty.receipt, "Context use: consulted=none.");
  } finally {
    dispose();
  }
});

test("recordConsultation decouples --material from full --consulted readback and enforces MAX_MATERIAL_RULES", async () => {
  const { root, dispose } = await createWorkspace();
  try {
    await seed(root, "p-1", [
      { op: "add", rule: rule("r1") },
      { op: "add", rule: rule("r2") },
      { op: "add", rule: rule("r3") },
      { op: "add", rule: rule("r4") },
      { op: "add", rule: rule("r5") },
    ], { approved: true });
    assert.equal(MAX_MATERIAL_RULES, 3);

    const bulkRejected = await recordConsultation({
      workspaceRoot: root,
      consulted: ["r1", "r2", "r3", "r4"],
      taskRef: "task-bulk",
      action: "changed_plan",
      today: TODAY,
    });
    assert.equal(bulkRejected.status, "failed");
    assert.equal(bulkRejected.reason, "invalid_ids");
    assert.match(bulkRejected.details.join("\n"), /at most 3 decisive rule ids/u);

    const missingRef = await recordConsultation({
      workspaceRoot: root,
      consulted: ["r1", "r2"],
      material: ["r1"],
      today: TODAY,
    });
    assert.equal(missingRef.status, "failed");

    const decoupled = await recordConsultation({
      workspaceRoot: root,
      consulted: ["r1", "r2", "r3", "r4"],
      material: ["r2", "r5"],
      taskRef: "task-decoupled",
      action: "prevented_error",
      today: TODAY,
    });
    assert.equal(decoupled.status, "ok");
    assert.deepEqual(decoupled.consulted, ["r1", "r2", "r3", "r4", "r5"]);
    const report = JSON.parse(readFileSync(join(root, ".agent-context", "reports", `material-use-${TODAY}.json`), "utf8"));
    assert.deepEqual(report.map((entry) => entry.ruleId), ["r2", "r5"]);
  } finally {
    dispose();
  }
});
