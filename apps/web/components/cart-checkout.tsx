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
  cancelCustomerCommerceOrder,
  checkoutCustomerCart,
  checkoutCustomerCartOnDelivery,
  checkoutRequestIdForCart,
  clearCheckoutRequestId,
  createCustomerPaynowIntent,
  ensureOpenCart,
  fetchZigExchangeRate,
  formatMoney,
  getCustomerOrder,
  fulfillmentLabel,
  getMyAccountSuspension,
  listCollectionWarehouses,
  listItemCollectionStock,
  loadCartLines,
  loadOpenCart,
  loadOwnCustomer,
  requireSession,
  setCartDeliveryPaymentMethod,
  setCustomerCartLineQty,
  setCustomerCartWarehouse,
  writeStoredCartId,
  type CartLineRow,
  type CartRow,
  type CollectionWarehouse,
  type CustomerRow,
  type DeliveryPaymentMethod,
  type ItemCollectionStock,
} from "@/lib/customer-storefront";
import { GuestCartCheckout } from "@/components/guest-cart-checkout";
import { PaynowButton, PaynowInlineBadge } from "@/components/paynow-button";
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
type Tender = "paynow" | "delivery";
type OnDeliveryMethod = Exclude<DeliveryPaymentMethod, "prepay">;

const ON_DELIVERY_OPTIONS: { method: OnDeliveryMethod; title: string; hint: string }[] = [
  { method: "cash_or_card_on_delivery", title: "Cash or card", hint: "Pay USD cash or swipe (ZimSwitch / Visa / Mastercard) at the door" },
  { method: "cash_on_delivery", title: "Cash", hint: "Have the exact USD amount ready" },
  { method: "card_on_delivery", title: "Card (swipe machine)", hint: "The driver brings a paired Zimbabwe bank swipe machine" },
];
type SettleCurrency = "USD" | "ZIG";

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
  const [tender, setTender] = useState<Tender>("paynow");
  const [onDelivery, setOnDelivery] = useState<OnDeliveryMethod>("cash_or_card_on_delivery");
  const [suspension, setSuspension] = useState<{ reason: string; owed: Owed } | null>(null);
  const [busy, setBusy] = useState(false);
  const [warehouseBusy, setWarehouseBusy] = useState(false);
  const [lineBusyId, setLineBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [collectionWarehouses, setCollectionWarehouses] = useState<CollectionWarehouse[]>([]);
  const [collectionStock, setCollectionStock] = useState<ItemCollectionStock[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>("");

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

    const whs = await listCollectionWarehouses(client);
    const whList = whs.ok ? whs.data : [];
    setCollectionWarehouses(whList);
    const defaultWh = whList.find((w) => !w.is_remote) ?? whList[0] ?? null;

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
      let activeCart = cart.data;
      if (activeCart.checkout_order_id) {
        const linked = await getCustomerOrder(client, activeCart.checkout_order_id);
        const expired =
          linked.ok &&
          (["payment_expired", "cancelled", "payment_failed"].includes(linked.data.status) ||
            (linked.data.reservation_expires_at != null &&
              Date.parse(linked.data.reservation_expires_at) <= Date.now()));
        if (expired) {
          const unlocked = await cancelCustomerCommerceOrder(client, activeCart.checkout_order_id);
          if (unlocked.ok && unlocked.data.state === "cancelled") {
            clearCheckoutRequestId(activeCart.id);
            activeCart = {
              ...activeCart,
              checkout_order_id: null,
              checkout_locked_at: null,
            };
          } else if (unlocked.ok && unlocked.data.state === "paid") {
            setCartCount(0);
            setStatus({
              kind: "ready",
              cart: null,
              lines: [],
              customer: customer.data,
            });
            return;
          }
        }
      }
      setFulfillment(activeCart.fulfillment_mode);
      setSelectedWarehouseId(activeCart.warehouse_id || defaultWh?.id || "");
      // Column newer than the generated types: the cart remembers a pay-on-delivery choice.
      const saved = (activeCart as unknown as { delivery_payment_method?: string }).delivery_payment_method;
      if (saved && saved !== "prepay" && activeCart.fulfillment_mode === "dispatch") {
        setTender("delivery");
        setOnDelivery(saved as OnDeliveryMethod);
      }
      const lines = await loadCartLines(client, activeCart.id);
      if (!lines.ok) {
        setStatus({ kind: "error", message: lines.error });
        return;
      }
      const primaryItemIds = lines.data
        .filter((l) => !l.is_core_charge && l.stock_item_id)
        .map((l) => l.stock_item_id as string);
      if (primaryItemIds.length > 0) {
        const stockRes = await listItemCollectionStock(client, primaryItemIds);
        setCollectionStock(stockRes.ok ? stockRes.data : []);
      } else {
        setCollectionStock([]);
      }
      setCartCount(countPrimaryCartItems(lines.data));
      setStatus({
        kind: "ready",
        cart: activeCart,
        lines: lines.data,
        customer: customer.data,
      });
      return;
    }

    setSelectedWarehouseId(defaultWh?.id ?? "");
    setCollectionStock([]);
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
    if (!onDeliveryAllowed && tender === "delivery") setTender("paynow");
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

  async function unlockReservation() {
    if (busy || lineBusyId !== null || status.kind !== "ready" || !status.cart?.checkout_order_id) return;
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      return;
    }
    const orderId = status.cart.checkout_order_id;
    setBusy(true);
    setMessage(null);
    const unlocked = await cancelCustomerCommerceOrder(client, orderId);
    setBusy(false);
    if (!unlocked.ok) {
      setMessage(unlocked.error);
      return;
    }
    if (unlocked.data.state === "paid") {
      setCartCount(0);
      notifyCartChanged();
      router.push(`/account/orders/${orderId}`);
      return;
    }
    clearCheckoutRequestId(status.cart.id);
    setStatus({
      kind: "ready",
      cart: {
        ...status.cart,
        checkout_order_id: null,
        checkout_locked_at: null,
      },
      lines: status.lines,
      customer: status.customer,
    });
    setMessage("Reservation cancelled. You can edit your cart now.");
  }

  async function updateLineQty(line: CartLineRow, nextQty: number) {
    if (busy || lineBusyId !== null || status.kind !== "ready" || !status.cart) return;
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      return;
    }
    setLineBusyId(line.id);
    setMessage(null);
    let currentCart = status.cart;
    if (currentCart.checkout_order_id) {
      const unlocked = await cancelCustomerCommerceOrder(client, currentCart.checkout_order_id);
      if (!unlocked.ok) {
        setMessage(unlocked.error);
        setLineBusyId(null);
        return;
      }
      if (unlocked.data.state === "paid") {
        const paidOrderId = currentCart.checkout_order_id;
        setLineBusyId(null);
        setCartCount(0);
        notifyCartChanged();
        router.push(`/account/orders/${paidOrderId}`);
        return;
      }
      clearCheckoutRequestId(currentCart.id);
      currentCart = {
        ...currentCart,
        checkout_order_id: null,
        checkout_locked_at: null,
      };
    }
    const updated = await setCustomerCartLineQty(client, line.id, nextQty);
    if (!updated.ok) {
      setMessage(updated.error);
      setLineBusyId(null);
      return;
    }
    clearCheckoutRequestId(currentCart.id);
    const reloaded = await loadCartLines(client, currentCart.id);
    setLineBusyId(null);
    if (!reloaded.ok) {
      setMessage(reloaded.error);
      notifyCartChanged();
      return;
    }
    setCartCount(countPrimaryCartItems(reloaded.data));
    setStatus({
      kind: "ready",
      cart: currentCart,
      lines: reloaded.data,
      customer: status.customer,
    });
    notifyCartChanged();
  }

  async function signOutForGuestCheckout() {
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    await client.auth.signOut();
    writeStoredCartId(null);
    setCartCount(0);
    notifyCartChanged();
    setBusy(false);
    await refresh();
  }

  async function signOutForCustomerLogin() {
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    await client.auth.signOut();
    writeStoredCartId(null);
    setCartCount(0);
    notifyCartChanged();
    router.push("/login?next=/cart");
  }

  async function switchCollectionWarehouse(nextWarehouseId: string) {
    if (!nextWarehouseId || busy || warehouseBusy || lineBusyId !== null) return;
    setMessage(null);
    const currentCart = status.kind === "ready" ? status.cart : null;
    const cartId = currentCart?.id ?? null;
    if (!cartId) {
      setSelectedWarehouseId(nextWarehouseId);
      return;
    }
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      return;
    }
    setWarehouseBusy(true);
    if (currentCart?.checkout_order_id) {
      const unlocked = await cancelCustomerCommerceOrder(client, currentCart.checkout_order_id);
      if (!unlocked.ok) {
        setMessage(unlocked.error);
        setWarehouseBusy(false);
        return;
      }
      if (unlocked.data.state === "paid") {
        const paidOrderId = currentCart.checkout_order_id;
        setWarehouseBusy(false);
        setCartCount(0);
        notifyCartChanged();
        router.push(`/account/orders/${paidOrderId}`);
        return;
      }
      clearCheckoutRequestId(cartId);
    }
    const res = await setCustomerCartWarehouse(client, cartId, nextWarehouseId);
    setWarehouseBusy(false);
    if (!res.ok) {
      setMessage(res.error);
      return;
    }
    clearCheckoutRequestId(cartId);
    setSelectedWarehouseId(res.data);
    await refresh();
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
        warehouseId: selectedWarehouseId || undefined,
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

  if (!customer) {
    return (
      <div className={styles.page}>
        <CartTitle />
        <div className={styles.lede} role="status">
          You are currently signed in with a staff account that does not have a
          customer shopping profile, so storefront customer cart edits and
          checkouts are disabled for this session.
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.75rem" }}>
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={() => void signOutForGuestCheckout()}
          >
            Sign out &amp; use guest checkout
          </button>
          <Link href="/staff/pos" className={styles.button} style={{ background: "var(--gtr-steel)" }}>
            Open Counter POS
          </Link>
          <button
            type="button"
            className={styles.button}
            style={{ background: "var(--gtr-steel)" }}
            disabled={busy}
            onClick={() => void signOutForCustomerLogin()}
          >
            Sign in with customer account
          </button>
        </div>
      </div>
    );
  }

  const creditHold = !!customer?.credit_hold;
  const creditLimit = Number(customer?.credit_limit ?? 0);
  const openBalance = Number(customer?.open_balance ?? 0);
  const projectedOpen = openBalance + totalUsd;
  const overLimit = creditLimit > 0 && projectedOpen > creditLimit;

  return (
    <div className={styles.page}>
      <CartTitle />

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
          {effectiveFulfillment === "immediate" && collectionWarehouses.length > 0
            ? ` · ${(collectionWarehouses.find((w) => w.id === (selectedWarehouseId || cart.warehouse_id)) ?? collectionWarehouses[0]).name}`
            : ""}
          {" · USD"}
        </p>
      ) : (
        <p className={styles.muted}>
          No open cart yet — add a part from search or choose options below.
        </p>
      )}

      {message ? (
        <p className={styles.lede} role="alert">
          {message}
        </p>
      ) : null}

      {cart?.checkout_order_id ? (
        <div className={styles.lede} role="status" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.75rem" }}>
          <span>
            This cart is linked to an unpaid checkout reservation (
            <Link href={`/account/orders/${cart.checkout_order_id}`}>view order</Link>).
            Editing or removing an item will cancel that reservation automatically.
          </span>
          <button
            type="button"
            className={styles.button}
            style={{ background: "var(--gtr-steel)" }}
            disabled={busy || lineBusyId !== null}
            onClick={() => void unlockReservation()}
          >
            Cancel reservation
          </button>
        </div>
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
            const controlsDisabled = busy || lineBusyId !== null;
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
                    <button
                      type="button"
                      className={styles.removeBtn}
                      aria-label={`Remove ${title} from cart`}
                      disabled={controlsDisabled}
                      onClick={() => void updateLineQty(line, 0)}
                    >
                      <Trash2 size={16} aria-hidden />
                    </button>
                  ) : null}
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
                        disabled={controlsDisabled}
                        onClick={() => void updateLineQty(line, Math.max(0, qty - 1))}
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
                  Pick up at your chosen collection point when ready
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

      {effectiveFulfillment === "immediate" && collectionWarehouses.length > 1 ? (
        <section className={styles.fulfill} aria-labelledby="collection-point-heading">
          <h2 id="collection-point-heading" className={styles.fulfillTitle}>
            Collection point
          </h2>
          <div className={styles.fulfillOptions}>
            {collectionWarehouses.map((wh) => {
              const primaryLines = lines.filter((l) => !l.is_core_charge && l.stock_item_id);
              const allAvailable =
                primaryLines.length === 0 ||
                collectionStock.length === 0 ||
                primaryLines.every((line) => {
                  const row = collectionStock.find(
                    (s) => s.stock_item_id === line.stock_item_id && s.warehouse_id === wh.id,
                  );
                  return (row?.qty_available ?? 0) >= Number(line.qty);
                });
              return (
                <label key={wh.id} className={styles.fulfillCard}>
                  <input
                    type="radio"
                    name="collectionPoint"
                    checked={(selectedWarehouseId || cart?.warehouse_id || collectionWarehouses[0]?.id) === wh.id}
                    disabled={busy || warehouseBusy || lineBusyId !== null}
                    onChange={() => void switchCollectionWarehouse(wh.id)}
                  />
                  <span>
                    <strong>{wh.name}</strong>
                    <span className={styles.muted} style={{ display: "block" }}>
                      {wh.collection_point}
                      {primaryLines.length > 0 && collectionStock.length > 0
                        ? allAvailable
                          ? " · All items available here"
                          : " · Some items out of stock at this collection point"
                        : ""}
                    </span>
                  </span>
                </label>
              );
            })}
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
              checked={tender === "paynow"}
              onChange={() => void chooseTender("paynow")}
            />
            <span>
              <PaynowInlineBadge />
              <span className={styles.muted} style={{ display: "block", marginTop: "0.25rem" }}>
                Pay online via Paynow (EcoCash, ZimSwitch, Visa, Mastercard, OneMoney, InnBucks)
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
                  ? `Not available: your account is suspended until what you owe (${owedText(suspension.owed)}) is settled. Pay online with Paynow instead.`
                  : onDeliveryAllowed
                    ? "Cash or card (Zimbabwe bank swipe machine) to the driver at your door"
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
      </section>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.75rem" }}>
        {tender === "delivery" ? (
          <button
            type="button"
            className={styles.button}
            disabled={busy || lineBusyId !== null || lines.length === 0}
            onClick={() => void onCheckout()}
          >
            {busy ? "Checking out…" : "Place order — pay on delivery"}
          </button>
        ) : (
          <PaynowButton
            label="Pay with Paynow"
            busy={busy}
            disabled={lineBusyId !== null || lines.length === 0}
            onClick={() => void onCheckout()}
          />
        )}
        <Link href="/search" className={styles.button} style={{ background: "var(--gtr-steel)" }}>
          Continue shopping
        </Link>
      </div>
    </div>
  );
}
