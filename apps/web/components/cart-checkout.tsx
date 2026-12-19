"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  iconSizeMd,
  iconStroke,
  Minus,
  Plus,
  ShoppingCart,
  Trash2,
} from "@/components/icons";
import { useStorefrontCustomer } from "@/components/storefront-customer-context";
import {
  countPrimaryCartItems,
  isEditableCartLine,
  notifyCartChanged,
} from "@/lib/cart-count";
import {
  checkoutCustomerCart,
  checkoutCustomerCartOnDelivery,
  checkoutRequestIdForCart,
  clearCheckoutRequestId,
  createCustomerContipayIntent,
  createCustomerEcocashIntent,
  createCustomerPaynowIntent,
  ensureOpenCart,
  fetchZigExchangeRate,
  formatMoney,
  getCustomerOrder,
  fulfillmentLabel,
  getMyAccountSuspension,
  loadCartLines,
  loadOpenCart,
  loadOwnCustomer,
  requireSession,
  setCartDeliveryPaymentMethod,
  setCustomerCartLineQty,
  type CartLineRow,
  type CartRow,
  type CustomerRow,
  type DeliveryPaymentMethod,
} from "@/lib/customer-storefront";
import { GuestCartCheckout } from "@/components/guest-cart-checkout";
import { createWebClient } from "@/lib/supabase";
import { owedText, type Owed } from "@/lib/money-owed";
import styles from "@/app/(storefront)/page.module.css";

function CartTitle() {
  return (
    <h1 className={styles.title}>
      <span className={styles.titleIcon} aria-hidden>
        <ShoppingCart size={iconSizeMd} strokeWidth={iconStroke} />
      </span>
      Cart
    </h1>
  );
}

type Fulfillment = "immediate" | "dispatch";
type Tender = "cash" | "contipay" | "paynow" | "ecocash" | "delivery";
type OnDeliveryMethod = Exclude<DeliveryPaymentMethod, "prepay">;

const ON_DELIVERY_OPTIONS: { method: OnDeliveryMethod; title: string; hint: string }[] = [
  { method: "cash_or_card_on_delivery", title: "Cash or card", hint: "Decide at the door" },
  { method: "cash_on_delivery", title: "Cash", hint: "Have the exact USD amount ready" },
  { method: "card_on_delivery", title: "Card", hint: "The driver brings a swipe machine" },
];
type SettleCurrency = "USD" | "ZIG";
type EcoCashMode = "saved" | "other";

type Status =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      cart: CartRow | null;
      lines: CartLineRow[];
      customer: CustomerRow | null;
    };

export function CartCheckout() {
  const router = useRouter();
  const { setCartCount } = useStorefrontCustomer();
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [fulfillment, setFulfillment] = useState<Fulfillment>("immediate");
  const [settleCurrency, setSettleCurrency] = useState<SettleCurrency>("USD");
  const [zigRate, setZigRate] = useState<number | null>(null);
  const [tender, setTender] = useState<Tender>("cash");
  const [ecocashMode, setEcocashMode] = useState<EcoCashMode>("saved");
  const [ecocashOther, setEcocashOther] = useState("");
  const [onDelivery, setOnDelivery] = useState<OnDeliveryMethod>("cash_or_card_on_delivery");
  const [suspension, setSuspension] = useState<{ reason: string; owed: Owed } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lineBusyId, setLineBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setStatus({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }

    const session = await requireSession(client);
    if (!session.ok) {
      setStatus({ kind: "auth" });
      return;
    }

    const rate = await fetchZigExchangeRate(client);
    setZigRate(rate);

    const suspended = await getMyAccountSuspension(client);
    setSuspension(suspended.ok ? suspended.data : null);

    const cart = await loadOpenCart(client);
    if (!cart.ok) {
      setStatus({ kind: "error", message: cart.error });
      return;
    }

    const customer = await loadOwnCustomer(client);
    if (!customer.ok) {
      setStatus({ kind: "error", message: customer.error });
      return;
    }

    if (cart.data) {
      setFulfillment(cart.data.fulfillment_mode);
      // Column newer than the generated types: the cart remembers a pay-on-delivery choice.
      const saved = (cart.data as unknown as { delivery_payment_method?: string }).delivery_payment_method;
      if (saved && saved !== "prepay" && cart.data.fulfillment_mode === "dispatch") {
        setTender("delivery");
        setOnDelivery(saved as OnDeliveryMethod);
      }
      const lines = await loadCartLines(client, cart.data.id);
      if (!lines.ok) {
        setStatus({ kind: "error", message: lines.error });
        return;
      }
      setCartCount(countPrimaryCartItems(lines.data));
      setStatus({
        kind: "ready",
        cart: cart.data,
        lines: lines.data,
        customer: customer.data,
      });
      return;
    }

    setCartCount(0);
    setStatus({
      kind: "ready",
      cart: null,
      lines: [],
      customer: customer.data,
    });
  }, [setCartCount]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const totalUsd = useMemo(() => {
    if (status.kind !== "ready") return 0;
    return status.lines.reduce((sum, line) => sum + Number(line.line_total), 0);
  }, [status]);

  const effectiveFulfillment: Fulfillment =
    status.kind === "ready" && status.cart ? status.cart.fulfillment_mode : fulfillment;
  const onDeliveryAllowed = effectiveFulfillment === "dispatch" && !suspension;

  // Pay on delivery exists only for dispatch; switching to collection drops it.
  useEffect(() => {
    if (!onDeliveryAllowed && tender === "delivery") setTender("cash");
  }, [onDeliveryAllowed, tender]);
  useEffect(() => {
    if (tender === "delivery") setSettleCurrency("USD");
  }, [tender]);

  async function chooseOnDelivery(method: OnDeliveryMethod) {
    setOnDelivery(method);
    setTender("delivery");
    const cartId = status.kind === "ready" ? status.cart?.id : null;
    const client = createWebClient();
    if (!cartId || !client) return;
    const saved = await setCartDeliveryPaymentMethod(client, cartId, method);
    if (!saved.ok) setMessage(saved.error);
  }

  async function chooseTender(next: Tender) {
    const leavingDelivery = tender === "delivery" && next !== "delivery";
    setTender(next);
    const cartId = status.kind === "ready" ? status.cart?.id : null;
    const client = createWebClient();
    if (leavingDelivery && cartId && client) {
      const saved = await setCartDeliveryPaymentMethod(client, cartId, "prepay");
      if (!saved.ok) setMessage(saved.error);
    }
  }

  const zigTotal = useMemo(
    () => (zigRate == null ? null : Math.round(totalUsd * zigRate * 100) / 100),
    [totalUsd, zigRate],
  );

  async function updateLineQty(line: CartLineRow, nextQty: number) {
    if (busy || lineBusyId !== null || status.kind !== "ready" || !status.cart) return;
    if (status.cart.checkout_order_id) return;
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      return;
    }
    setLineBusyId(line.id);
    setMessage(null);
    const updated = await setCustomerCartLineQty(client, line.id, nextQty);
    if (!updated.ok) {
      setMessage(updated.error);
      setLineBusyId(null);
      return;
    }
    clearCheckoutRequestId(status.cart.id);
    const reloaded = await loadCartLines(client, status.cart.id);
    setLineBusyId(null);
    if (!reloaded.ok) {
      setMessage(reloaded.error);
      notifyCartChanged();
      return;
    }
    setCartCount(countPrimaryCartItems(reloaded.data));
    setStatus({
      kind: "ready",
      cart: status.cart,
      lines: reloaded.data,
      customer: status.customer,
    });
    notifyCartChanged();
  }

  async function onCheckout() {
    setBusy(true);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(false);
      return;
    }

    let cartId = status.kind === "ready" ? status.cart?.id : null;
    if (!cartId) {
      const created = await ensureOpenCart(client, {
        currency: "USD",
        fulfillmentMode: fulfillment,
        exchangeRate: 1,
      });
      if (!created.ok) {
        setMessage(created.error);
        setBusy(false);
        return;
      }
      cartId = created.data.id;
    }

    const linesResult = await loadCartLines(client, cartId);
    if (!linesResult.ok) {
      setMessage(linesResult.error);
      setBusy(false);
      return;
    }
    if (!linesResult.data.length) {
      setMessage("Add a part before checkout.");
      setBusy(false);
      return;
    }

    if (tender === "delivery") {
      if (!onDeliveryAllowed) {
        setMessage(suspension ? "Pay on delivery is not available while your account is suspended." : "Pay on delivery is only for nationwide dispatch.");
        setBusy(false);
        return;
      }
      // Invoiced now; the driver collects the balance at the door (no online payment step).
      const placed = await checkoutCustomerCartOnDelivery(client, cartId, onDelivery);
      setBusy(false);
      if (!placed.ok) {
        setMessage(placed.error);
        return;
      }
      setCartCount(0);
      notifyCartChanged();
      setMessage("Order placed. Pay the driver when it arrives.");
      router.push(`/account/orders/${placed.data}`);
      return;
    }

    const requestedZigRate =
      settleCurrency === "ZIG" ? await fetchZigExchangeRate(client) : null;
    if (settleCurrency === "ZIG" && requestedZigRate == null) {
      setMessage(
        "ZiG settlement is unavailable because Finance has not published a verified exchange rate. Choose USD or try again after the rate is configured.",
      );
      setSettleCurrency("USD");
      setBusy(false);
      return;
    }

    let checkoutRequestId: string;
    try {
      checkoutRequestId = checkoutRequestIdForCart(cartId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to create a secure checkout request id.");
      setBusy(false);
      return;
    }

    const staged = await checkoutCustomerCart(client, cartId, checkoutRequestId);
    if (!staged.ok) {
      // The request id remains in localStorage. A retry therefore resolves to the
      // same server-side order if the first response was lost after commit.
      setMessage(staged.error);
      setBusy(false);
      return;
    }
    setCartCount(0);
    notifyCartChanged();

    const order = await getCustomerOrder(client, staged.data);
    if (!order.ok) {
      setMessage(
        `Order ${staged.data} was reserved, but its status could not be reloaded: ${order.error}. Open Orders to continue payment.`,
      );
      setBusy(false);
      router.push(`/account/orders/${staged.data}`);
      return;
    }

    const orderTotal = order.data.total;
    const rate = requestedZigRate ?? 1;
    const settlement =
      settleCurrency === "ZIG" && requestedZigRate != null
        ? {
            currency: "ZIG" as const,
            amount: Math.round(orderTotal * requestedZigRate * 100) / 100,
            exchangeRate: requestedZigRate,
          }
        : undefined;

    if (tender === "contipay") {
      const intent = await createCustomerContipayIntent(
        client,
        staged.data,
        "ecocash",
        settlement,
      );
      if (!intent.ok) {
        setMessage(
          `Order reserved, but ContiPay could not start: ${intent.error}. Retry payment from the order page before the reservation expires.`,
        );
        setBusy(false);
        router.push(`/account/orders/${staged.data}`);
        return;
      }
      if (intent.data.checkoutUrl) {
        setBusy(false);
        window.location.assign(intent.data.checkoutUrl);
        return;
      }
      setMessage(
        settlement
          ? `Order reserved. ContiPay intent ready (settle ZiG ${settlement.amount.toFixed(2)} @ ${rate}).`
          : "Order reserved. ContiPay intent ready; payment confirmation is pending.",
      );
      setBusy(false);
      router.push(`/account/orders/${staged.data}`);
      return;
    }

    if (tender === "paynow") {
      const intent = await createCustomerPaynowIntent(
        client,
        staged.data,
        "ecocash",
        settlement,
      );
      if (!intent.ok) {
        setMessage(
          `Order reserved, but Paynow could not start: ${intent.error}. Retry payment from the order page before the reservation expires.`,
        );
        setBusy(false);
        router.push(`/account/orders/${staged.data}`);
        return;
      }
      if (intent.data.checkoutUrl) {
        setBusy(false);
        window.location.assign(intent.data.checkoutUrl);
        return;
      }
      setMessage(
        settlement
          ? `Order reserved. Paynow intent ready (settle ZiG ${settlement.amount.toFixed(2)} @ ${rate}).`
          : "Order reserved. Paynow intent ready; payment confirmation is pending.",
      );
      setBusy(false);
      router.push(`/account/orders/${staged.data}`);
      return;
    }

    if (tender === "ecocash") {
      const intent = await createCustomerEcocashIntent(client, staged.data, {
        payerMode: ecocashMode,
        payerMsisdn: ecocashMode === "other" ? ecocashOther : null,
        settlement,
      });
      if (!intent.ok) {
        setMessage(
          `Order reserved, but EcoCash direct could not start: ${intent.error}. Retry payment from the order page before the reservation expires.`,
        );
        setBusy(false);
        router.push(`/account/orders/${staged.data}`);
        return;
      }
      setMessage(
        intent.data.message ??
          "Order reserved. EcoCash PIN request sent — approve it on the payer handset.",
      );
      setBusy(false);
      router.push(`/account/orders/${staged.data}`);
      return;
    }

    // Cash / bank is deliberately not treated as settlement. No invoice, journal
    // or stock issue is posted until a verified payment is recorded.
    setBusy(false);
    setMessage(
      settlement
        ? `Order reserved. Pay ZiG ${settlement.amount.toFixed(2)} (rate ${rate} ZiG/USD) before the reservation expires.`
        : "Order reserved. Pay USD at the counter or by bank transfer before the reservation expires.",
    );
    router.push(`/account/orders/${staged.data}`);
  }

  if (status.kind === "loading") {
    return (
      <div className={styles.page}>
        <CartTitle />
        <p className={styles.lede}>Loading cart…</p>
      </div>
    );
  }
  if (status.kind === "auth") return <GuestCartCheckout />;
  if (status.kind === "error") {
    return (
      <div className={styles.page}>
        <CartTitle />
        <p className={styles.lede} role="alert">
          {status.message}
        </p>
        <button type="button" className={styles.button} onClick={() => void refresh()}>
          Retry
        </button>
      </div>
    );
  }

  const { cart, lines, customer } = status;
  const creditHold = !!customer?.credit_hold;
  const creditLimit = Number(customer?.credit_limit ?? 0);
  const openBalance = Number(customer?.open_balance ?? 0);
  const projectedOpen = openBalance + totalUsd;
  const overLimit = creditLimit > 0 && projectedOpen > creditLimit;

  return (
    <div className={styles.page}>
      <CartTitle />
      <p className={styles.lede}>
        Prices and cart totals are in USD. After the total is calculated you can
        choose to settle in ZiG at today&apos;s finance rate.
      </p>

      {customer && (creditHold || overLimit) ? (
        <p className={styles.lede} role="status">
          {creditHold
            ? "Your trade account is on credit hold. This checkout still requires payment before invoicing or fulfillment."
            : `This cart would exceed your trade credit limit (${formatMoney(creditLimit, "USD")}; open ${formatMoney(openBalance, "USD")} + cart ${formatMoney(totalUsd, "USD")}). Online checkout still requires payment before invoicing or fulfillment.`}
          {" "}
          See <Link href="/b2b">B2B credit</Link> for account-credit options.
        </p>
      ) : null}

      {cart ? (
        <p className={styles.muted}>
          Cart <code className={styles.sku}>{cart.document_number ?? cart.id}</code>
          {" · "}
          {fulfillmentLabel(cart.fulfillment_mode)}
          {" · USD"}
        </p>
      ) : (
        <p className={styles.muted}>
          No open cart yet — add a part from search or choose options below.
        </p>
      )}

      {cart?.checkout_order_id ? (
        <p className={styles.lede} role="status">
          This cart is linked to an active checkout reservation. Finish or cancel
          that order in <Link href="/account/orders">My Orders</Link> before
          editing items.
        </p>
      ) : null}

      <div className={styles.cartList} role="list" aria-label="Cart items">
        {lines.length === 0 ? (
          <p className={styles.cartEmpty}>Cart is empty.</p>
        ) : (
          lines.map((line) => {
            const title = line.is_core_charge
              ? "Core / deposit"
              : (line.stock_items?.description ?? "Part");
            const qty = Math.max(1, Math.round(Number(line.qty)));
            const editable = isEditableCartLine(line);
            const controlsDisabled =
              busy || lineBusyId !== null || Boolean(cart?.checkout_order_id);
            const unitPrice = Number(line.unit_price);
            return (
              <div key={line.id} className={styles.cartItem} role="listitem">
                <div className={styles.cartItemInfo}>
                  <strong>{title}</strong>
                  <span className={styles.cartItemMeta}>
                    {!editable
                      ? "Follows item quantity"
                      : qty > 1 && Number.isFinite(unitPrice) && unitPrice > 0
                        ? `${formatMoney(unitPrice, "USD")} each`
                        : "USD"}
                  </span>
                </div>
                <div className={styles.cartItemControls}>
                  {editable ? (
                    <div
                      className={styles.qtyStepper}
                      role="group"
                      aria-label={`Quantity for ${title}`}
                    >
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        aria-label={`Decrease quantity for ${title}`}
                        disabled={controlsDisabled || qty <= 1}
                        onClick={() => void updateLineQty(line, Math.max(1, qty - 1))}
                      >
                        <Minus size={15} aria-hidden />
                      </button>
                      <span className={styles.qtyValue} aria-live="polite">
                        {qty}
                      </span>
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        aria-label={`Increase quantity for ${title}`}
                        disabled={controlsDisabled}
                        onClick={() => void updateLineQty(line, qty + 1)}
                      >
                        <Plus size={15} aria-hidden />
                      </button>
                    </div>
                  ) : (
                    <span className={styles.cartItemMeta}>Qty {line.qty}</span>
                  )}
                  <span className={`${styles.moneyUsd} ${styles.cartLineTotal}`}>
                    {formatMoney(Number(line.line_total), "USD")}
                  </span>
                  {editable ? (
                    <button
                      type="button"
                      className={styles.removeBtn}
                      aria-label={`Remove ${title} from cart`}
                      disabled={controlsDisabled}
                      onClick={() => void updateLineQty(line, 0)}
                    >
                      <Trash2 size={15} aria-hidden />
                      <span>Remove</span>
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {lines.length > 0 ? (
        <p className={styles.lede}>
          Total{" "}
          <strong className={styles.moneyUsd}>
            {formatMoney(totalUsd, "USD")}
          </strong>
        </p>
      ) : null}

      {!cart ? (
        <section className={styles.fulfill} aria-labelledby="fulfill-heading">
          <h2 id="fulfill-heading" className={styles.fulfillTitle}>
            How do you want it?
          </h2>
          <div className={styles.fulfillOptions}>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="fulfill"
                checked={fulfillment === "immediate"}
                onChange={() => setFulfillment("immediate")}
              />
              <span>
                <strong>Click &amp; collect</strong>
                <span className={styles.muted}>
                  Pick up at Harare counter when ready
                </span>
              </span>
            </label>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="fulfill"
                checked={fulfillment === "dispatch"}
                onChange={() => setFulfillment("dispatch")}
              />
              <span>
                <strong>Nationwide dispatch</strong>
                <span className={styles.muted}>Courier to your address</span>
              </span>
            </label>
          </div>
        </section>
      ) : null}

      {lines.length > 0 ? (
        <section className={styles.fulfill} aria-labelledby="settle-heading">
          <h2 id="settle-heading" className={styles.fulfillTitle}>
            Settle in
          </h2>
          <div className={styles.fulfillOptions}>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="settle"
                checked={settleCurrency === "USD"}
                onChange={() => setSettleCurrency("USD")}
              />
              <span>
                <strong>USD</strong>
                <span className={styles.muted}>
                  {formatMoney(totalUsd, "USD")}
                </span>
              </span>
            </label>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="settle"
                checked={settleCurrency === "ZIG"}
                onChange={() => setSettleCurrency("ZIG")}
                disabled={zigRate == null || tender === "delivery"}
              />
              <span>
                <strong>ZiG</strong>
                <span className={styles.muted}>
                  {tender === "delivery"
                    ? "Pay on delivery is collected in USD"
                    : zigRate != null && zigTotal != null
                    ? `≈ ${formatMoney(zigTotal, "ZIG")} @ ${zigRate} ZiG per USD (today's rate)`
                    : "Unavailable until Finance publishes a verified exchange rate"}
                </span>
              </span>
            </label>
          </div>
        </section>
      ) : null}

      <section className={styles.fulfill} aria-labelledby="pay-heading">
        <h2 id="pay-heading" className={styles.fulfillTitle}>
          How will you pay?
        </h2>
        <div className={styles.fulfillOptions}>
          <label className={styles.fulfillCard}>
            <input
              type="radio"
              name="tender"
              checked={tender === "cash"}
              onChange={() => void chooseTender("cash")}
            />
            <span>
              <strong>Cash / bank</strong>
              <span className={styles.muted}>
                Reserve stock, then pay before the reservation expires
              </span>
            </span>
          </label>
          <label className={styles.fulfillCard}>
            <input
              type="radio"
              name="tender"
              checked={tender === "contipay"}
              onChange={() => void chooseTender("contipay")}
            />
            <span>
              <strong>ContiPay</strong>
              <span className={styles.muted}>EcoCash, Visa, ZimSwitch</span>
            </span>
          </label>
          <label className={styles.fulfillCard}>
            <input
              type="radio"
              name="tender"
              checked={tender === "paynow"}
              onChange={() => void chooseTender("paynow")}
            />
            <span>
              <strong>Paynow</strong>
              <span className={styles.muted}>Mobile money &amp; card</span>
            </span>
          </label>
          <label className={styles.fulfillCard}>
            <input
              type="radio"
              name="tender"
              checked={tender === "ecocash"}
              onChange={() => void chooseTender("ecocash")}
            />
            <span>
              <strong>EcoCash direct</strong>
              <span className={styles.muted}>
                PIN on phone — not via ContiPay/Paynow
              </span>
            </span>
          </label>
          <label
            className={styles.fulfillCard}
            style={onDeliveryAllowed ? undefined : { opacity: 0.6 }}
          >
            <input
              type="radio"
              name="tender"
              checked={tender === "delivery"}
              disabled={!onDeliveryAllowed}
              onChange={() => void chooseOnDelivery(onDelivery)}
            />
            <span>
              <strong>Pay on delivery</strong>
              <span className={styles.muted}>
                {suspension
                  ? `Not available: your account is suspended until what you owe (${owedText(suspension.owed)}) is settled. Pay online now instead.`
                  : onDeliveryAllowed
                    ? "Cash or card to the driver at your door"
                    : "Only for nationwide dispatch — this order is click & collect"}
              </span>
            </span>
          </label>
        </div>
        {tender === "delivery" ? (
          <div className={styles.fulfillOptions} style={{ marginTop: "0.75rem" }}>
            {ON_DELIVERY_OPTIONS.map((o) => (
              <label key={o.method} className={styles.fulfillCard}>
                <input
                  type="radio"
                  name="onDelivery"
                  checked={onDelivery === o.method}
                  onChange={() => void chooseOnDelivery(o.method)}
                />
                <span>
                  <strong>{o.title}</strong>
                  <span className={styles.muted}>{o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
        {tender === "ecocash" ? (
          <div className={styles.fulfillOptions} style={{ marginTop: "0.75rem" }}>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="ecocashMode"
                checked={ecocashMode === "saved"}
                onChange={() => setEcocashMode("saved")}
              />
              <span>
                <strong>Use saved / profile number</strong>
                <span className={styles.muted}>Fastest if your EcoCash is on file</span>
              </span>
            </label>
            <label className={styles.fulfillCard}>
              <input
                type="radio"
                name="ecocashMode"
                checked={ecocashMode === "other"}
                onChange={() => setEcocashMode("other")}
              />
              <span>
                <strong>Different EcoCash number</strong>
                <span className={styles.muted}>07… or +263…</span>
              </span>
            </label>
            {ecocashMode === "other" ? (
              <input
                type="tel"
                className={styles.input ?? undefined}
                placeholder="EcoCash number"
                value={ecocashOther}
                onChange={(e) => setEcocashOther(e.target.value)}
                style={{ width: "100%", padding: "0.5rem", marginTop: "0.5rem" }}
              />
            ) : null}
          </div>
        ) : null}
      </section>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem" }}>
        <button
          type="button"
          className={styles.button}
          disabled={busy || lineBusyId !== null || lines.length === 0}
          onClick={() => void onCheckout()}
        >
          {busy ? "Checking out…" : tender === "delivery" ? "Place order — pay on delivery" : "Checkout"}
        </button>
        <Link href="/search" className={styles.button} style={{ background: "var(--gtr-steel)" }}>
          Continue shopping
        </Link>
      </div>
      {message ? (
        <p className={styles.lede} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
