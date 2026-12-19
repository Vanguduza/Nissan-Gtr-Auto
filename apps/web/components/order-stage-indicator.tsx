"use client";

import styles from "@/components/account.module.css";

export type OrderStageState = "completed" | "current" | "upcoming";

export type OrderStage = {
  label: string;
  state: OrderStageState;
  detail?: string;
};

const PAID_OR_PROCESSING_STATES = new Set([
  "paid",
  "posted",
  "allocation_pending",
  "ready_for_pick",
  "picking",
  "packed",
  "ready_for_collection",
  "dispatch_ready",
  "dispatched",
  "delivered",
  "partially_fulfilled",
]);

const PICKED_STATES = new Set([
  "packed",
  "ready_for_collection",
  "dispatch_ready",
  "dispatched",
  "delivered",
  "partially_fulfilled",
]);

const DISPATCH_OR_READY_STATES = new Set([
  "ready_for_collection",
  "dispatch_ready",
  "dispatched",
  "delivered",
]);

export function computeOrderStages(input: {
  status: string;
  fulfillmentMode: string;
  pickListStatus?: string | null;
  deliveryNoteStatus?: string | null;
  deliveryStatus?: string | null;
  paid?: boolean;
  invoiceCreated?: boolean;
  deliveryPaymentMethod?: string | null;
}): OrderStage[] {
  const status = input.status.toLowerCase();
  const isImmediate = input.fulfillmentMode === "immediate";
  const pickStatus = (input.pickListStatus ?? "").toLowerCase();
  const dnStatus = (input.deliveryNoteStatus ?? "").toLowerCase();
  const jobStatus = (input.deliveryStatus ?? "").toLowerCase();
  const isPod =
    input.deliveryPaymentMethod === "cash_on_delivery" ||
    input.deliveryPaymentMethod === "card_on_delivery" ||
    input.deliveryPaymentMethod === "cash_or_card_on_delivery";

  const orderConfirmed =
    Boolean(input.paid) ||
    Boolean(input.invoiceCreated) ||
    PAID_OR_PROCESSING_STATES.has(status) ||
    isPod && !["awaiting_payment", "payment_processing", "payment_failed", "payment_expired", "cancelled"].includes(status);

  const pickedDone =
    PICKED_STATES.has(status) ||
    ["picked", "completed", "done"].includes(pickStatus) ||
    Boolean(dnStatus);

  const readyOrOutDone =
    DISPATCH_OR_READY_STATES.has(status) ||
    ["dispatched", "delivered", "completed", "submitted"].includes(dnStatus) ||
    ["dispatched", "delivered", "completed"].includes(jobStatus);

  const finalDone =
    status === "delivered" ||
    dnStatus === "delivered" ||
    dnStatus === "submitted" ||
    jobStatus === "delivered" ||
    jobStatus === "completed";

  let currentIndex = 0;
  if (finalDone) currentIndex = 3;
  else if (readyOrOutDone) currentIndex = 2;
  else if (pickedDone) currentIndex = 1;
  else if (orderConfirmed) currentIndex = 1;
  else currentIndex = 0;

  // Stage 1 is completed once order is confirmed (payment received or invoiced POD);
  // stage 2..4 reflect fulfillment completion.
  const labels = [
    {
      label: "Order received",
      detail: orderConfirmed
        ? undefined
        : isPod
          ? "Awaiting dispatch confirmation"
          : "Awaiting payment confirmation",
    },
    { label: "Picked" },
    {
      label: isImmediate ? "Ready for counter pickup" : "Out for delivery",
    },
    {
      label: isImmediate ? "Collected" : "Delivered",
    },
  ];

  return labels.map((item, idx) => {
    let state: OrderStageState;
    if (finalDone) {
      state = "completed";
    } else if (idx < currentIndex) {
      state = "completed";
    } else if (idx === currentIndex) {
      state = "current";
    } else {
      state = "upcoming";
    }
    return {
      label: item.label,
      state,
      detail: idx === currentIndex ? item.detail : undefined,
    };
  });
}

export function OrderStageIndicator({ stages }: { stages: OrderStage[] }) {
  return (
    <ol className={styles.stageTimeline} aria-label="Order processing stages">
      {stages.map((stage, index) => {
        const isCurrent = stage.state === "current";
        const isCompleted = stage.state === "completed";
        const itemClass = isCurrent
          ? `${styles.stageItem} ${styles.stageCurrent}`
          : isCompleted
            ? `${styles.stageItem} ${styles.stageCompleted}`
            : `${styles.stageItem} ${styles.stageUpcoming}`;
        return (
          <li
            key={stage.label}
            className={itemClass}
            aria-current={isCurrent ? "step" : undefined}
          >
            <div className={styles.stageTrack} aria-hidden="true">
              <span className={styles.stageDot}>
                {isCompleted ? "✓" : index + 1}
              </span>
              {index < stages.length - 1 ? (
                <span className={styles.stageRail} />
              ) : null}
            </div>
            <div className={styles.stageContent}>
              <div className={styles.stageLabelRow}>
                <span className={styles.stageLabel}>{stage.label}</span>
                {isCurrent ? (
                  <span className={styles.stageBadge}>Current stage</span>
                ) : isCompleted ? (
                  <span className={styles.stageDoneLabel}>Done</span>
                ) : null}
              </div>
              {stage.detail ? (
                <span className={styles.stageDetail}>{stage.detail}</span>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
