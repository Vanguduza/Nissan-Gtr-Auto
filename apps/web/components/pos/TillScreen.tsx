"use client";

import { ArrowDownToLine, ArrowUpFromLine, Lock, LockOpen, ShieldCheck, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatMoney } from "@/lib/pos/money";
import type { CashMovementKind, DenominationCount, HandoverOperator, PosCurrency, ReasonCode, TillCloseResult, TillCurrencyMode, TillSession } from "@/lib/pos/types";
import type { PosStore } from "@/lib/pos/use-pos";
import { Modal } from "./PosDialogs";
import { Segment } from "./PosScreens";
import styles from "./pos.module.css";

/** Notes and coins the drawer is counted in, largest first. */
const DENOMINATIONS: Record<PosCurrency, number[]> = {
  USD: [100, 50, 20, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.01],
  ZIG: [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.25, 0.1],
};

/** "US$ 50" for notes, "50c" for coins — how a cashier names what is in the drawer. */
function denominationLabel(d: number, currency: PosCurrency): string {
  if (d >= 1) return `${currency === "USD" ? "US$" : "ZiG"} ${d}`;
  return `${Math.round(d * 100)}c`;
}

/** Cash-in reasons are the operator's own; cash-out reasons come from the configured list. */
const CASH_IN_REASONS: ReasonCode[] = [
  { code: "float_top_up", label: "Float top-up", requiresNotes: false },
  { code: "change_from_safe", label: "Change from the safe", requiresNotes: false },
  { code: "other_cash_in", label: "Other", requiresNotes: true },
];

/** A configured cash-out reason decides the movement kind the ledger records. */
function cashOutKind(code: string): CashMovementKind {
  if (code === "petty_cash") return "petty_cash";
  if (code === "bank_drop") return "bank_drop";
  if (code === "customer_refund") return "cash_refund";
  return "cash_out";
}

function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const STATUS_LABEL = { open: "Open", variance_pending: "Variance awaiting manager", closed: "Closed" } as const;

function OpenTillCard({ pos }: { pos: PosStore }) {
  const [warehouseId, setWarehouseId] = useState(pos.setup.warehouseId ?? pos.warehouses[0]?.id ?? "");
  const [mode, setMode] = useState<TillCurrencyMode>("BOTH");
  const [float, setFloat] = useState("");
  const [usdFloat, setUsdFloat] = useState("");
  const [zigFloat, setZigFloat] = useState("");
  useEffect(() => {
    if (!warehouseId && pos.warehouses[0]) setWarehouseId(pos.warehouses[0].id);
  }, [pos.warehouses, warehouseId]);
  const amount = float === "" ? NaN : Number(float);
  const usdAmount = usdFloat === "" ? 0 : Number(usdFloat);
  const zigAmount = zigFloat === "" ? 0 : Number(zigFloat);
  const validSingle = float !== "" && Number.isFinite(amount) && amount >= 0;
  const validBoth = Number.isFinite(usdAmount) && usdAmount >= 0 && Number.isFinite(zigAmount) && zigAmount >= 0;
  return (
    <form
      className={styles.list}
      onSubmit={async (e) => {
        e.preventDefault();
        if (mode === "BOTH") {
          if (await pos.openDualTill(warehouseId, usdAmount, zigAmount)) {
            setUsdFloat("");
            setZigFloat("");
          }
          return;
        }
        if (await pos.openTill(warehouseId, amount, mode)) setFloat("");
      }}
    >
      <div className={styles.listRow}>
        <span>
          <div className={styles.listTitle}>
            <LockOpen size={14} aria-hidden /> Open the till
          </div>
          <div className={styles.muted}>
            Count the float into the drawer, then open the till to start selling. Choose USD, ZiG, or both currencies together.
          </div>
        </span>
      </div>
      <div className={styles.formGrid}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Selling from</span>
          <select className={styles.input} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            {pos.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.code})
              </option>
            ))}
          </select>
        </label>
        {mode === "BOTH" ? (
          <>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>USD opening float</span>
              <input
                className={styles.input}
                inputMode="decimal"
                value={usdFloat}
                onChange={(e) => setUsdFloat(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.00"
                aria-label="USD opening float"
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>ZiG opening float</span>
              <input
                className={styles.input}
                inputMode="decimal"
                value={zigFloat}
                onChange={(e) => setZigFloat(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.00"
                aria-label="ZiG opening float"
              />
            </label>
          </>
        ) : (
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Opening float ({mode === "USD" ? "USD" : "ZiG"})</span>
            <input
              className={styles.input}
              inputMode="decimal"
              value={float}
              onChange={(e) => setFloat(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="0.00"
              aria-label="Opening float"
            />
          </label>
        )}
      </div>
      <div className={styles.rowEnd} style={{ flexWrap: "wrap" }}>
        <Segment
          label="Till currency"
          value={mode}
          options={[
            { id: "USD", label: "USD" },
            { id: "ZIG", label: "ZiG" },
            { id: "BOTH", label: "Both (USD & ZiG)" },
          ]}
          onChange={setMode}
        />
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pos.busy || !warehouseId || (mode === "BOTH" ? !validBoth : !validSingle)}
        >
          {mode === "BOTH" ? "Open both drawers" : "Open till"}
        </button>
      </div>
    </form>
  );
}

function SecondDrawerBar({ pos, existing }: { pos: PosStore; existing: TillSession }) {
  const missing: PosCurrency = existing.currency === "USD" ? "ZIG" : "USD";
  const [float, setFloat] = useState("");
  const [expanded, setExpanded] = useState(false);
  const amount = float === "" ? 0 : Number(float);
  if (!expanded) {
    return (
      <div className={styles.listRow}>
        <span className={styles.muted}>Need to take {missing === "USD" ? "USD" : "ZiG"} cash too? Open a second drawer at this warehouse.</span>
        <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setExpanded(true)}>
          <LockOpen size={14} aria-hidden /> Open {missing === "USD" ? "USD" : "ZiG"} drawer
        </button>
      </div>
    );
  }
  return (
    <form
      className={styles.listRow}
      style={{ flexWrap: "wrap", gap: 10 }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (await pos.openTill(existing.warehouseId, amount, missing)) {
          setFloat("");
          setExpanded(false);
        }
      }}
    >
      <label className={styles.field} style={{ minWidth: 160 }}>
        <span className={styles.fieldLabel}>{missing === "USD" ? "USD" : "ZiG"} opening float</span>
        <input
          className={styles.input}
          inputMode="decimal"
          value={float}
          onChange={(e) => setFloat(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0.00"
          autoFocus
        />
      </label>
      <div className={styles.row}>
        <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setExpanded(false)}>
          Cancel
        </button>
        <button type="submit" className={styles.primaryButton} disabled={pos.busy || !Number.isFinite(amount) || amount < 0}>
          Open {missing === "USD" ? "USD" : "ZiG"}
        </button>
      </div>
    </form>
  );
}

function CashMovementDialog({
  pos,
  session,
  direction,
  onClose,
}: {
  pos: PosStore;
  session: TillSession;
  direction: "in" | "out";
  onClose: () => void;
}) {
  const [reasons, setReasons] = useState<ReasonCode[]>(direction === "in" ? CASH_IN_REASONS : []);
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  useEffect(() => {
    if (direction === "out") void pos.gateway.listReasons("cash_out").then((r) => setReasons(r.ok ? r.data : []));
  }, [direction, pos.gateway]);
  const chosen = reasons.find((r) => r.code === reason) ?? null;
  const value = Number(amount);
  const currency = session.currency;
  return (
    <Modal title={`${direction === "in" ? "Cash in" : "Cash out"} · ${currency === "USD" ? "USD" : "ZiG"}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!chosen) return;
          const kind = direction === "in" ? "cash_in" : cashOutKind(chosen.code);
          if (await pos.cashMovement(kind, value, chosen.code, chosen.label, notes.trim() || null, session.id)) onClose();
        }}
      >
        <p className={styles.muted}>
          {direction === "in" ? (
            "Money added to the drawer during the shift."
          ) : (
            <>
              <ShieldCheck size={14} aria-hidden /> Money taken out of the drawer needs a manager to approve.
            </>
          )}
        </p>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Amount ({currency === "USD" ? "USD" : "ZiG"})</span>
            <input className={styles.input} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} autoFocus />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Reason</span>
            <select className={styles.input} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {reasons.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={styles.field} style={{ marginTop: 12 }}>
          <span className={styles.fieldLabel}>{chosen?.requiresNotes ? "Notes (required)" : "Notes (optional)"}</span>
          <input className={styles.input} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {pos.error ? <p className={`${styles.statusBanner} ${styles.statusError}`} role="alert">{pos.error}</p> : null}
        <div className={styles.rowEnd}>
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={pos.busy || !chosen || !(value > 0) || Boolean(chosen?.requiresNotes && !notes.trim())}
          >
            {direction === "in" ? "Record cash in" : "Ask manager"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function HandoverDialog({ pos, session, onClose }: { pos: PosStore; session: TillSession; onClose: () => void }) {
  const [operators, setOperators] = useState<HandoverOperator[]>([]);
  const [userId, setUserId] = useState("");
  useEffect(() => {
    void pos.loadHandoverOperators().then(setOperators);
  }, [pos]);
  const others = operators.filter((o) => o.userId !== session.operatorUserId);
  const chosen = others.find((o) => o.userId === userId) ?? null;
  const openDrawerCount = pos.openTills.filter((t) => t.status === "open").length;
  return (
    <Modal title="Hand over the till" onClose={onClose}>
      <p className={styles.muted}>
        {openDrawerCount > 1
          ? "Both currency drawers and their cash move to the next operator without closing"
          : "The drawer and its cash move to the next operator without closing"}{" "}
        — even if they have not logged in yet. Completing the handover automatically clocks them in. A manager approves the handover.
      </p>
      <div className={styles.list} role="radiogroup" aria-label="Next operator">
        {others.length === 0 ? <div className={styles.emptyCard}>No other active sales staff.</div> : null}
        {others.map((o) => {
          const clockLabel = o.isClockedIn
            ? "Clocked in"
            : o.hasLoggedIn === false
              ? "Not logged in yet · will auto clock in"
              : "Not clocked in · will auto clock in";
          return (
            <button
              key={o.userId}
              type="button"
              role="radio"
              aria-checked={userId === o.userId}
              className={`${styles.listRow} ${userId === o.userId ? styles.listRowSelected : ""}`}
              style={{ textAlign: "left", border: 0, font: "inherit", cursor: "pointer" }}
              onClick={() => setUserId(o.userId)}
            >
              <span>
                <span className={styles.listTitle}>{o.fullName}</span>
                <div className={styles.muted}>
                  {o.employeeCode} · {o.roles.join(", ")} · {clockLabel}
                </div>
              </span>
            </button>
          );
        })}
      </div>
      <div className={styles.rowEnd}>
        <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={styles.primaryButton}
          disabled={!chosen}
          onClick={() => {
            if (!chosen) return;
            pos.requestManager({
              kind: "handover",
              sessionId: session.id,
              userId: chosen.userId,
              name: chosen.fullName,
              isClockedIn: chosen.isClockedIn,
              drawerCount: openDrawerCount,
            });
            onClose();
          }}
        >
          Ask manager
        </button>
      </div>
    </Modal>
  );
}

/** Blind count by denomination: the expected cash stays hidden until the count is submitted. */
function CloseTillDialog({ pos, session, onClose }: { pos: PosStore; session: TillSession; onClose: () => void }) {
  const currency = session.currency;
  const [qty, setQty] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const [needsReason, setNeedsReason] = useState(false);
  const [reasons, setReasons] = useState<ReasonCode[]>([]);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<TillCloseResult | null>(null);
  const counts: DenominationCount[] = useMemo(
    () => DENOMINATIONS[currency].map((d) => ({ denomination: d, quantity: Math.max(0, Math.floor(Number(qty[String(d)] ?? 0)) || 0) })),
    [currency, qty],
  );
  const counted = counts.reduce((s, c) => s + c.denomination * c.quantity, 0);
  useEffect(() => {
    if (needsReason) void pos.gateway.listReasons("till_variance").then((r) => setReasons(r.ok ? r.data : []));
  }, [needsReason, pos.gateway]);
  const chosen = reasons.find((r) => r.code === reason) ?? null;

  if (result) {
    const over = result.variance > 0;
    return (
      <Modal title={result.status === "closed" ? `${currency === "USD" ? "USD" : "ZiG"} till closed` : "Variance awaiting manager"} onClose={onClose}>
        <div className={styles.list}>
          <div className={styles.listRow}>
            <span className={styles.listTitle}>Counted</span>
            <span>{formatMoney(result.countedCash, currency)}</span>
          </div>
          <div className={styles.listRow}>
            <span className={styles.listTitle}>Expected</span>
            <span>{formatMoney(result.expectedCash, currency)}</span>
          </div>
          <div className={styles.listRow}>
            <span className={styles.listTitle}>Variance</span>
            <span>
              {Math.abs(result.variance) < 0.005 ? "None" : `${formatMoney(Math.abs(result.variance), currency)} ${over ? "over" : "short"}`}
            </span>
          </div>
        </div>
        <p className={styles.muted}>
          {result.status === "closed"
            ? "The till is closed. Open a new till to sell again in this currency."
            : "A manager must approve the variance before this till is closed."}
        </p>
        <div className={styles.rowEnd}>
          {result.status === "variance_pending" ? (
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => {
                pos.requestManager({ kind: "tillVariance", sessionId: result.sessionId, currency, variance: result.variance });
                onClose();
              }}
            >
              Manager approval
            </button>
          ) : null}
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Close ${currency === "USD" ? "USD" : "ZiG"} till`} onClose={onClose} wide>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const res = await pos.closeTill(counts, needsReason ? reason || null : null, notes.trim() || null, session.id);
          if (res === "needs_reason") setNeedsReason(true);
          else if (res) setResult(res);
        }}
      >
        <p className={styles.muted}>
          Count every note and coin in the drawer (leave all blank if empty). The expected amount is shown after you submit.
        </p>
        <div className={styles.formGrid} style={{ gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))" }}>
          {DENOMINATIONS[currency].map((d) => (
            <label key={d} className={styles.field}>
              <span className={styles.fieldLabel}>{denominationLabel(d, currency)}</span>
              <input
                className={styles.input}
                inputMode="numeric"
                value={qty[String(d)] ?? ""}
                onChange={(e) => setQty((cur) => ({ ...cur, [String(d)]: e.target.value.replace(/[^0-9]/g, "") }))}
                placeholder="0"
                aria-label={`Number of ${denominationLabel(d, currency)}`}
              />
            </label>
          ))}
        </div>
        <div className={styles.listRow} style={{ marginTop: 12 }}>
          <span className={styles.listTitle}>Counted</span>
          <span>{formatMoney(counted, currency)}</span>
        </div>
        {needsReason ? (
          <div className={`${styles.statusBanner} ${styles.statusError}`} role="alert">
            The count does not match the till. Choose a reason, then submit again.
          </div>
        ) : null}
        {needsReason ? (
          <label className={styles.field} style={{ marginTop: 12 }}>
            <span className={styles.fieldLabel}>Reason for the difference</span>
            <select className={styles.input} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {reasons.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className={styles.field} style={{ marginTop: 12 }}>
          <span className={styles.fieldLabel}>{chosen?.requiresNotes ? "Notes (required)" : "Notes (optional)"}</span>
          <input className={styles.input} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {pos.error && !needsReason ? <p className={`${styles.statusBanner} ${styles.statusError}`} role="alert">{pos.error}</p> : null}
        <div className={styles.rowEnd}>
          <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={pos.busy || counted < 0 || (needsReason && (!reason || Boolean(chosen?.requiresNotes && !notes.trim())))}
          >
            Submit count
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Till destination: open (USD, ZiG, or both), cash movements, handover, blind close, variance approval, history. */
export function TillScreen({ pos }: { pos: PosStore }) {
  const [dialog, setDialog] = useState<{ kind: "in" | "out" | "handover" | "close"; session: TillSession } | null>(null);
  const active = pos.openTills;
  const openSessions = active.filter((t) => t.status === "open");
  const primaryOpen = openSessions[0] ?? null;
  const statusKey = active.map((t) => `${t.id}:${t.status}`).join(",");
  useEffect(() => {
    void pos.refreshTillHistory();
    // Reload when any active till changes state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey]);

  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <h2 className={styles.panelTitle}>Till</h2>
        {active.length > 0 ? (
          <span className={styles.badge}>
            {openSessions.length === 2
              ? "Open · USD & ZiG"
              : active.length === 1
                ? STATUS_LABEL[active[0]!.status]
                : `${openSessions.length} open · ${active.length - openSessions.length} pending`}
          </span>
        ) : null}
      </div>

      {!pos.tillLoaded ? <div className={styles.emptyCard}>Checking the till…</div> : null}
      {pos.tillLoaded && active.length === 0 ? <OpenTillCard pos={pos} /> : null}

      {active.length > 0 ? (
        <div className={styles.list}>
          {active.map((t) => {
            const warehouse = pos.warehouses.find((w) => w.id === t.warehouseId);
            return (
              <div key={t.id} className={styles.list} style={{ gap: 6 }}>
                <div className={styles.listRow}>
                  <span>
                    <div className={styles.listTitle}>
                      {t.status === "open" ? <LockOpen size={14} aria-hidden /> : <Lock size={14} aria-hidden />}{" "}
                      {warehouse ? `${warehouse.name} (${warehouse.code})` : "Till"} · {t.currency === "USD" ? "USD" : "ZiG"}
                    </div>
                    <div className={styles.muted}>
                      Opened {when(t.openedAt)} · float {formatMoney(t.openingFloat, t.currency)}
                    </div>
                  </span>
                  <span className={styles.badge}>{STATUS_LABEL[t.status]}</span>
                </div>
                {t.status === "open" ? (
                  <div className={styles.rowEnd} style={{ flexWrap: "wrap" }}>
                    <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setDialog({ kind: "in", session: t })}>
                      <ArrowDownToLine size={16} aria-hidden /> Cash in
                    </button>
                    <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setDialog({ kind: "out", session: t })}>
                      <ArrowUpFromLine size={16} aria-hidden /> Cash out
                    </button>
                    <button type="button" className={styles.primaryButton} onClick={() => setDialog({ kind: "close", session: t })}>
                      Close {t.currency === "USD" ? "USD" : "ZiG"}
                    </button>
                  </div>
                ) : (
                  <div className={styles.listRow}>
                    <span>
                      <div className={styles.listTitle}>Counted {formatMoney(t.countedCash ?? 0, t.currency)}</div>
                      <div className={styles.muted}>
                        {t.variance != null
                          ? `${formatMoney(Math.abs(t.variance), t.currency)} ${t.variance < 0 ? "short" : "over"} — a manager must approve before the till closes.`
                          : "A manager must approve the variance before the till closes."}
                      </div>
                    </span>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => pos.requestManager({ kind: "tillVariance", sessionId: t.id, currency: t.currency, variance: t.variance })}
                    >
                      Manager approval
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {active.length === 1 && active[0]!.status === "open" ? <SecondDrawerBar pos={pos} existing={active[0]!} /> : null}
          {primaryOpen ? (
            <div className={styles.rowEnd} style={{ flexWrap: "wrap" }}>
              <button type="button" className={`${styles.softButton} ${styles.inlineButton}`} onClick={() => setDialog({ kind: "handover", session: primaryOpen })}>
                <Users size={16} aria-hidden /> {openSessions.length > 1 ? "Hand over both drawers" : "Hand over"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={styles.sectionHead} style={{ marginTop: 18 }}>
        <h3 className={styles.sectionTitle}>Recent tills</h3>
      </div>
      <div className={styles.list}>
        {pos.tillHistory.length === 0 ? <div className={styles.emptyCard}>No till sessions yet.</div> : null}
        {pos.tillHistory.map((t) => (
          <div key={t.id} className={styles.listRow}>
            <span>
              <div className={styles.listTitle}>
                {when(t.openedAt)} · {t.currency === "USD" ? "USD" : "ZiG"}
              </div>
              <div className={styles.muted}>
                {STATUS_LABEL[t.status]} · float {formatMoney(t.openingFloat, t.currency)}
                {t.countedCash != null ? ` · counted ${formatMoney(t.countedCash, t.currency)}` : ""}
                {t.variance != null && Math.abs(t.variance) >= 0.005
                  ? ` · ${formatMoney(Math.abs(t.variance), t.currency)} ${t.variance < 0 ? "short" : "over"}`
                  : ""}
              </div>
            </span>
          </div>
        ))}
      </div>

      {dialog?.kind === "in" || dialog?.kind === "out" ? (
        <CashMovementDialog pos={pos} session={dialog.session} direction={dialog.kind} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "handover" ? <HandoverDialog pos={pos} session={dialog.session} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "close" ? <CloseTillDialog pos={pos} session={dialog.session} onClose={() => setDialog(null)} /> : null}
    </section>
  );
}
