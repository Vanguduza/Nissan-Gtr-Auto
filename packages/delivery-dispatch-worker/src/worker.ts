/**
 * Temporal worker host for `DeliveryDispatchWorkflow` (§H H1).
 *
 * Edge `delivery-dispatch-cycle` remains the fire-and-assign bridge.
 * This process hosts the named Temporal workflow + SQL activities.
 * No Fleetbase. Requires TEMPORAL_ADDRESS + Supabase env for live run.
 */
import { Client, Connection } from "@temporalio/client";
import { runDispatchQueue } from "./dispatch-queue.ts";
import { temporalTransport } from "./temporal-transport.ts";
import { NativeConnection, Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  createDispatchActivities,
  createSupabaseRpcClientFromEnv,
} from "./activities.ts";
import { createDurableDispatchActivities } from "./durable-activities.ts";
import { DELIVERY_DISPATCH_WORKFLOW, DELIVERY_DISPATCH_WORKFLOW_ENTRY } from "./workflow-types.ts";


async function main(): Promise<void> {
  const address = process.env.TEMPORAL_ADDRESS?.trim();
  if (!address) {
    throw new Error(
      "TEMPORAL_ADDRESS required — refuse silent localhost (set env or use package .env.example)",
    );
  }
  const namespace = process.env.TEMPORAL_NAMESPACE?.trim() || "default";
  const autoAccept = process.env.DISPATCH_AUTO_ACCEPT_OFFERS === "1";
  // The legacy immediate-assignment workflow must never share the durable
  // offer queue: their workflow histories and activity contracts differ.
  const TASK_QUEUE = process.env.TEMPORAL_TASK_QUEUE?.trim() ||
    (autoAccept ? "gtr-delivery-dispatch-immediate" : "gtr-delivery-dispatch");
  if (autoAccept !== TASK_QUEUE.endsWith("-immediate")) {
    throw new Error("explicit immediate mode requires a distinct -immediate task queue");
  }

  const client = createSupabaseRpcClientFromEnv();
  const transport = temporalTransport();
  const connection = await NativeConnection.connect({ address, ...transport });
  const activities = autoAccept
    ? createDispatchActivities(client, { autoAcceptOffers: true })
    : createDurableDispatchActivities(client);

  const workflowsPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    autoAccept ? "workflows/dispatch.ts" : DELIVERY_DISPATCH_WORKFLOW_ENTRY,
  );

  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue: TASK_QUEUE,
    workflowsPath,
    activities,
  });

  console.log(
    JSON.stringify({
      msg: "delivery-dispatch-worker listening",
      workflow: DELIVERY_DISPATCH_WORKFLOW,
      taskQueue: TASK_QUEUE,
      address,
      namespace,
      autoAcceptOffers: autoAccept,
    }),
  );

  const controller = new AbortController();
  const queueConnection = autoAccept ? null : await Connection.connect({ address, ...transport });
  const queue = queueConnection
    ? runDispatchQueue(client,new Client({connection:queueConnection,namespace}),TASK_QUEUE,controller.signal)
    : Promise.resolve();
  try {
    await worker.run();
  } finally {
    controller.abort();
    await queue;
    await queueConnection?.close();
    await connection.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
