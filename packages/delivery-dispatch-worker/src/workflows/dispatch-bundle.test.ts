import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import {
  DELIVERY_DISPATCH_WORKFLOW,
  DELIVERY_DISPATCH_WORKFLOW_ENTRY,
} from "../workflow-types.ts";

test("worker entrypoint bundles the named dispatch workflow", async () => {
  const workflowsPath = fileURLToPath(
    new URL("../" + DELIVERY_DISPATCH_WORKFLOW_ENTRY, import.meta.url),
  );
  const bundle = await bundleWorkflowCode({ workflowsPath });
  assert.ok(bundle.code.includes(DELIVERY_DISPATCH_WORKFLOW));
});
