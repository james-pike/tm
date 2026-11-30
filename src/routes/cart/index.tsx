/**
 * Checkout page. This is the "details" step that used to live inside the cart
 * drawer, lifted onto its own route so it's a real, linkable URL (the standard
 * ecommerce mini-cart → checkout-page flow). The design is unchanged: it reuses
 * the exact drawer markup and classes (.drawer.cart-drawer / .checkout-modal__*
 * / .cart-drawer__*), so it renders pixel-identical to the old drawer step.
 *
 * The cart itself stays a slide-in drawer in the layout; its "Checkout" button
 * now navigates here. Payment is purchase-order only, matching the rest of the Tamarack store;
 * every order ships to the one fixed address (shown read-only).
 */
import { component$, useSignal, useStore, useComputed$, useContext, useVisibleTask$, $ } from "@builder.io/qwik";
import { Link, useNavigate, useLocation } from "@builder.io/qwik-city";
import type { DocumentHead } from "@builder.io/qwik-city";
import { Modal, Collapsible } from "@qwik-ui/headless";
import { LocaleContext, t } from "../../i18n";
import { colorName } from "../apparel/products";
import { LoginTypeContext, useSubmitOrder } from "../layout";
import { AllowancePanel } from "../../components/allowance-panel/allowance-panel";
import { isPortal, currentSeason, remainingAllowance } from "../../lib/portals";

// Provincial tax rates — mirrors the layout's table so the checkout total can
// update live as soon as a province is picked (the server re-derives it too).
const PROVINCE_TAX: Record<string, number> = {
  AB: 0.05, BC: 0.12, MB: 0.12, NB: 0.15, NL: 0.15,
  NS: 0.14, ON: 0.13, PE: 0.15, QC: 0.14975, SK: 0.11,
};
const taxRateFor = (code: string): number | undefined => PROVINCE_TAX[code];

function stripColorSuffix(name: string): string {
  const i = name.lastIndexOf(" - ");
  return i > -1 ? name.slice(0, i) : name;
}

interface CartItem {
  name: string;
  sku: string;
  category: string;
  size: string;
  color: string;
  quantity: number;
  price: number;
  img: string;
  waist?: string;
  length?: string;
  variant?: string;
  code?: string;
}

/** How long the order-success modal stays up before returning home. */

export default component$(() => {
  const nav = useNavigate();
  const locale = useContext(LocaleContext);
  const loginType = useContext(LoginTypeContext);
  const orderAction = useSubmitOrder();

  const cart = useStore<{ items: CartItem[] }>({ items: [] });
  const cartHydrated = useSignal(false);

  const summaryOpen = useSignal(true);
  // Phones + tablets: two steps on two routes — /cart (the cart, with a
  // Checkout button) and /checkout (the form, summary collapsed above it).
  // Desktop shows both side by side on either route. Same page component.
  const loc = useLocation();
  const onCheckoutRoute = useComputed$(() => /^\/checkout\b/.test(loc.url.pathname));
  // The order summary is the cart, so it's open — except on the phone / tablet
  // checkout step, where it collapses above the form. Follows the route, so it
  // also applies after moving between /cart and /checkout without a reload.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(({ track }) => {
    const onCheckout = track(() => onCheckoutRoute.value);
    summaryOpen.value = !(onCheckout && window.innerWidth < 1000);
  });
  const formError = useSignal("");
  const formTouched = useSignal(false);
  const submitting = useSignal(false);
  const orderSubmitted = useSignal(false);
  const orderNum = useSignal("");
  // Server/submission failure (DB, network) shown in a prominent modal — as
  // visible as the success modal — separate from inline field-validation.
  const serverError = useSignal("");
  const showError = useSignal(false);
  // One stable idempotency key per checkout visit — shared across all retries
  // so a re-submit can never create a duplicate order (server dedupes on it).
  const idempotencyKey = useSignal("");

  const empFirstName = useSignal("");
  const empLastName = useSignal("");
  const empEmail = useSignal("");
  const empPhone = useSignal("");
  const empDept = useSignal("");
  // Fixed shipping address (the only one; shown read-only): 3187 Albion Road South, Ottawa.
  const empProvince = useSignal("ON");
  const empAddress1 = useSignal("3187 Albion Road South");
  const empCity = useSignal("Ottawa");
  const empPostal = useSignal("K1V 8Y3");
  const empPO = useSignal("");

  const cartCount = useComputed$(() => cart.items.reduce((sum, i) => sum + i.quantity, 0));
  const subtotal = useComputed$(() => cart.items.reduce((sum, i) => sum + (Number(i.price) || 0) * i.quantity, 0));
  const taxRate = useComputed$(() => taxRateFor(empProvince.value));
  const taxAmount = useComputed$(() => (taxRate.value === undefined ? undefined : subtotal.value * taxRate.value));
  const orderTotal = useComputed$(() => subtotal.value + (taxAmount.value ?? 0));
  const taxLabel = useComputed$(() => {
    if (taxRate.value === undefined) return t("cart.invoice.tax", locale.value);
    const pct = +(taxRate.value * 100).toFixed(3);
    return `${t("cart.invoice.tax", locale.value)} (${empProvince.value} ${pct}%)`;
  });
  // Every required field filled + a PO number — drives the greyed-out button.
  // Detailed email/phone/postal FORMAT checks stay on submit.
  const emailBad = useComputed$(() => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(empEmail.value.trim()));
  const phoneBad = useComputed$(() => {
    const pd = empPhone.value.replace(/[^\d]/g, "");
    return pd.length < 10 || pd.length > 15 || !/^[\d\s+()\-.]+$/.test(empPhone.value.trim());
  });
  const postalBad = useComputed$(() => !/^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/.test(empPostal.value.trim()));
  const canPlaceOrder = useComputed$(() => {
    if (!empFirstName.value.trim() || !empLastName.value.trim() || !empEmail.value.trim()
        || !empPhone.value.trim() || !empProvince.value) return false;
    if (!empAddress1.value.trim() || !empCity.value.trim() || !empPostal.value.trim()) return false;
    if (!empPO.value.trim()) return false;
    // Filled in correctly, not just filled in: the same format checks submit uses.
    if (emailBad.value || phoneBad.value || postalBad.value) return false;
    return true;
  });

  // Load the cart from localStorage (the drawer writes it there) and stay in
  // sync with add/remove events fired elsewhere in the app.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(({ cleanup }) => {
    const loadCart = () => {
      try {
        const saved = localStorage.getItem(`ce_cart_mn_${loginType.value || "clothing"}`);
        cart.items = saved ? (JSON.parse(saved) as CartItem[]) : [];
      } catch {
        cart.items = [];
      }
      cartHydrated.value = true;
    };
    loadCart();
    window.addEventListener("cart-updated", loadCart);
    cleanup(() => window.removeEventListener("cart-updated", loadCart));
  });

  // The cart and checkout are one page: the order summary is the cart (change
  // quantity / remove). Writes the same localStorage cart the layout reads, then
  // tells it to reload. Going below 1 removes the line.
  const cartCapMsg = useSignal("");
  const updateQty = $((index: number, delta: number) => {
    const it = cart.items[index];
    if (!it) return;
    // The portal's quantity cap applies here too (as in the old cart drawer): a
    // group (e.g. "5 shirts") can't be pushed past its allowance from the cart.
    if (delta > 0 && it.sku && isPortal(loginType.value)) {
      const rm = remainingAllowance(loginType.value, currentSeason(), it.sku, cart.items);
      if (rm.group && rm.remaining <= 0) {
        const msg = `Allowance reached: ${rm.cap} ${rm.group.label} per order. Anything more needs office approval.`;
        cartCapMsg.value = msg;
        setTimeout(() => { if (cartCapMsg.value === msg) cartCapMsg.value = ""; }, 4000);
        return;
      }
    }
    cartCapMsg.value = "";
    const floor = 1;
    const q = it.quantity + delta;
    const next = q < floor ? cart.items.filter((_, j) => j !== index) : cart.items.map((x, j) => (j === index ? { ...x, quantity: q } : x));
    cart.items = next;
    try {
      localStorage.setItem(`ce_cart_mn_${loginType.value || "clothing"}`, JSON.stringify(next));
      document.cookie = `ce_cart_count=${next.reduce((n, x) => n + x.quantity, 0)};path=/;max-age=31536000`;
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("cart-updated"));
  });

  // Mint one idempotency key for this checkout visit (client-side only, so SSR
  // and client agree). Retries reuse it; a fresh visit gets a fresh key.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(() => {
    if (idempotencyKey.value) return;
    try {
      idempotencyKey.value = crypto.randomUUID();
    } catch {
      idempotencyKey.value = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  });

  const submitOrder = $(async () => {
    if (submitting.value) return;
    // TEST-SELF typed in the PO or Email box: fill every empty field with working
    // test data, send the confirmation to the tester, and mark the order TEST-SELF
    // (the server then leaves staff off the email) — a test order in one step.
    if ([empPO.value, empEmail.value].some((v) => v.trim().toUpperCase() === "TEST-SELF")) {
      if (!empFirstName.value.trim()) empFirstName.value = "Test";
      if (!empLastName.value.trim()) empLastName.value = "Self";
      if (!empEmail.value.trim() || empEmail.value.trim().toUpperCase() === "TEST-SELF") empEmail.value = "jamesandrewpike@gmail.com";
      if (!empPhone.value.trim()) empPhone.value = "613-555-0100";
      if (!empAddress1.value.trim()) empAddress1.value = "123 Test Street";
      if (!empCity.value.trim()) empCity.value = "Ottawa";
      if (!empProvince.value) empProvince.value = "ON";
      if (!empPostal.value.trim()) empPostal.value = "K1A 0B1";
      empPO.value = "TEST-SELF";
      // Let the derived "all fields valid" check catch up with the filled values.
      for (let i = 0; i < 20 && !canPlaceOrder.value; i++) await new Promise((r) => setTimeout(r, 25));
    }
    formTouched.value = true;
    if (!canPlaceOrder.value) {
      formError.value = t("cart.error.required", locale.value);
      requestAnimationFrame(() => document.querySelector(".checkout-page .checkout-modal__field--error")?.scrollIntoView({ behavior: "smooth", block: "center" }));
      return;
    }
    if (!empFirstName.value || !empLastName.value || !empAddress1.value || !empCity.value
        || !empPostal.value || !empEmail.value || !empPhone.value || !empProvince.value || !empPO.value) {
      formError.value = t("cart.error.required", locale.value);
      return;
    }
    // Field-format checks — collect ALL failures so every invalid field is
    // reported together in one submit, not one at a time.
    const fmtErrors: string[] = [];
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(empEmail.value.trim())) fmtErrors.push(t("cart.error.email", locale.value));
    const phoneDigits = empPhone.value.replace(/[^\d]/g, "");
    if (phoneDigits.length < 10 || phoneDigits.length > 15 || !/^[\d\s+()\-.]+$/.test(empPhone.value.trim())) fmtErrors.push(t("cart.error.phone", locale.value));
    if (!/^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/.test(empPostal.value.trim())) fmtErrors.push(t("cart.error.postal", locale.value));
    if (fmtErrors.length) {
      formError.value = fmtErrors.join("\n");
      return;
    }
    formError.value = "";

    // Guarantee a key even if the mount task hasn't run yet.
    if (!idempotencyKey.value) {
      try {
        idempotencyKey.value = crypto.randomUUID();
      } catch {
        idempotencyKey.value = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      }
    }

    const device: "mobile" | "tablet" | "desktop" = window.innerWidth <= 600 ? "mobile" : window.innerWidth <= 1024 ? "tablet" : "desktop";
    const orderData = {
      paymentMethod: "po" as const,
      device,
      employee: {
        name: `${empFirstName.value} ${empLastName.value}`,
        email: empEmail.value,
        phone: empPhone.value,
        department: empDept.value,
        province: empProvince.value,
        address1: empAddress1.value,
        city: empCity.value,
        postal: empPostal.value,
        po: empPO.value,
      },
      items: cart.items.map((i: any) => ({
        name: i.name || "",
        sku: i.sku || "",
        color: i.color || "",
        size: i.size || "",
        quantity: Number(i.quantity) || 1,
        price: Number(i.price) || 0,
        ...(i.waist ? { waist: i.waist } : {}),
        ...(i.length ? { length: i.length } : {}),
        ...(i.variant ? { variant: i.variant } : {}),
        ...(i.logoPosition ? { logoPosition: i.logoPosition } : {}),
        ...(i.logoStyle ? { logoStyle: i.logoStyle } : {}),
        ...(i.code ? { code: i.code } : {}),
      })),
      date: new Date().toLocaleDateString("en-CA"),
      // Stable per-checkout key so retries can't create a duplicate order.
      idempotencyKey: idempotencyKey.value,
    };

    submitting.value = true;

    // Auto-retry until the order is confirmed placed, then surface a failure.
    // Both transient network drops and server-reported failures are retried —
    // safe because the idempotency key means a re-submit that already saved
    // just returns the same order rather than creating a second one. This
    // covers Turso cold starts and blips transparently while the spinner spins.
    const MAX_TRIES = 3;
    let v: any = null;
    let lastNetworkErr: any = null;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        const result = await orderAction.submit(orderData);
        v = result?.value ?? null;
        lastNetworkErr = null;
      } catch (err) {
        lastNetworkErr = err;
        v = null;
        console.error(`Order submit threw (attempt ${attempt}/${MAX_TRIES}):`, err);
      }
      if (v?.success === true) break;
      console.error(`Order not confirmed (attempt ${attempt}/${MAX_TRIES}):`, v ?? lastNetworkErr);
      if (attempt < MAX_TRIES) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }

    if (v?.success !== true) {
      let msg = "";
      if (lastNetworkErr) {
        msg = (lastNetworkErr as Error)?.message || t("cart.error.network", locale.value);
      } else {
        msg = v?.message;
        if (!msg && v?.fieldErrors) {
          const flat: string[] = [];
          const walk = (obj: any) => {
            if (Array.isArray(obj)) flat.push(...obj.map(String));
            else if (obj && typeof obj === "object") Object.values(obj).forEach(walk);
          };
          walk(v.fieldErrors);
          msg = flat.join(", ");
        }
        if (!msg && v?.formErrors?.length) msg = v.formErrors.join(", ");
        msg = msg || t("cart.error.unconfirmed", locale.value);
      }
      serverError.value = msg;
      showError.value = true;
      console.error("Order submission failed after retries.");
      submitting.value = false;
      return;
    }

    // Order saved. Clear the cart, tell the rest of the app, and show the
    // confirmation. (Checkout is PO-only, so there's never a Stripe redirect.)
    orderNum.value = v?.orderNumber || "";
    try {
      localStorage.removeItem(`ce_cart_mn_${loginType.value || "clothing"}`);
      document.cookie = "ce_cart_count=0;path=/;max-age=31536000";
    } catch { /* ignore */ }
    cart.items = [];
    window.dispatchEvent(new CustomEvent("cart-updated"));
    orderSubmitted.value = true;
    submitting.value = false;
  });

  // Closing the success modal (Esc or clicking outside) fades the page out and
  // does a full load of "/" so every signal resets cleanly, same as Home.
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(({ track }) => {
    const open = track(() => orderSubmitted.value);
    const leave = () => {
      if ((window as any).__ocLeaving) return;
      (window as any).__ocLeaving = true;
      document.body.style.transition = "opacity 0.45s ease";
      document.body.style.opacity = "0";
      setTimeout(() => { window.location.href = "/"; }, 450);
    };
    if (!open && orderNum.value) leave();
  });
  // The panel is a full-screen overlay, so qwik-ui never sees a "backdrop"
  // click; treat a click/tap on the overlay itself (outside the card) as close.
  // iOS Safari doesn't deliver a tap's "click" to a document listener when the
  // tapped element isn't clickable, so also listen for the tap itself
  // (pointerup), and the overlay gets cursor: pointer (global.css).
  // eslint-disable-next-line qwik/no-use-visible-task
  useVisibleTask$(({ cleanup }) => {
    const onTap = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (orderSubmitted.value && el?.classList?.contains("order-confirm-panel")) orderSubmitted.value = false;
    };
    document.addEventListener("click", onTap);
    document.addEventListener("pointerup", onTap);
    cleanup(() => {
      document.removeEventListener("click", onTap);
      document.removeEventListener("pointerup", onTap);
    });
  });

  const isEmpty = cartHydrated.value && cart.items.length === 0;

  return (
    <div class={`modal-overlay checkout-page ${onCheckoutRoute.value ? "checkout-page--step-details" : "checkout-page--step-cart"}`}>
      <div class="drawer cart-drawer">
        <div class="cart-drawer__site-header">
          <Link href="/" class="site-header__logo">
            <img src="/tamarack-logo-white.png" alt="Tamarack" class="site-header__logo-img" width="200" height="200" loading="eager" decoding="sync" />
          </Link>
          <nav class="site-header__nav">
            <button class="cart-btn" onClick$={() => nav("/")}>
              <span class="cart-btn__label">{t("cart.mycart", locale.value)}</span>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>
            </button>
          </nav>
        </div>
        <div class="cart-drawer__header">
          <h2 class="cart-drawer__title">{t("cart.title", locale.value)} <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 002 1.61h9.72a2 2 0 002-1.61L23 6H6"/></svg></h2>
          <Link href="/" class="modal__close cart-drawer__close-desktop">x</Link>
        </div>
        {isEmpty ? (
          <div class="cart-drawer__empty">
            <p>{t("cart.empty", locale.value)}</p>
            <Link href="/" class="cart-drawer__back-link">{t("cart.backtoapparel", locale.value)}</Link>
          </div>
        ) : (
          <>
            <div class="cart-drawer__details-step">
              <Link href="/" class="cart-drawer__back-btn cart-drawer__back-btn--shop">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
                {locale.value === "fr" ? "Retour" : "Back"}
              </Link>
              {/* Phones + tablets, checkout step: back to the cart step. */}
              <Link href="/cart/" class="cart-drawer__back-btn cart-drawer__back-btn--cart">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
                {t("cart.backtocart", locale.value)}
              </Link>
              <Collapsible.Root class="cart-drawer__summary" bind:open={summaryOpen}>
                <Collapsible.Trigger class="cart-drawer__checkout-title">
                  {t("cart.ordersummary", locale.value)} — {cartCount.value} {cartCount.value !== 1 ? t("cart.items", locale.value) : t("cart.item", locale.value)}
                </Collapsible.Trigger>
                <Collapsible.Content>
                  <div class="cart-drawer__summary-list">
                    {cart.items.map((item, i) => (
                      <div key={`${item.name}-${item.size}-${item.color}`} class="cart-drawer__summary-item cart-line">
                        <Link href={item.sku ? `/${item.sku}/` : "/"} class="cart-line__img"><img src={item.img} alt="" width="56" height="56" /></Link>
                        <div class="cart-line__main">
                          <Link href={item.sku ? `/${item.sku}/` : "/"} class="cart-line__name">{stripColorSuffix(item.name)}</Link>
                          <div class="cart-line__meta">
                            {item.color && item.color.startsWith("#") && <span class="cart-drawer__summary-swatch" style={{ background: item.color }} aria-hidden="true" />}
                            {[item.color ? (item.color.startsWith("#") ? colorName(item.color, locale.value) : item.color) : "", item.size || ""].filter(Boolean).join(" / ")}
                            {(item as any).logoPosition ? <span class="cart-drawer__summary-logo">&nbsp;· Logo: {(item as any).logoPosition}{(item as any).logoStyle ? ` (${(item as any).logoStyle})` : ""}</span> : null}
                          </div>
                        </div>
                        <div class="cart-table__qty-controls cart-line__qty">
                          <button type="button" class="cart-table__qty-btn" aria-label={`Decrease quantity of ${item.name}`} onClick$={() => updateQty(i, -1)}>-</button>
                          <span>{`${item.quantity}`}</span>
                          <button type="button" class="cart-table__qty-btn" aria-label={`Increase quantity of ${item.name}`} onClick$={() => updateQty(i, 1)}>+</button>
                        </div>
                        <span class="cart-line__price">{loginType.value !== "tech" ? `$${(((Number(item.price) || 0) * item.quantity)).toFixed(2)}` : ""}</span>
                        <button type="button" class="cart-line__remove" aria-label={`Remove ${item.name}`} title={locale.value === "fr" ? "Retirer" : "Remove"} onClick$={() => updateQty(i, -item.quantity)}>×</button>
                      </div>
                    ))}
                    {loginType.value !== "tech" && (
                      <>
                        <div class="cart-drawer__summary-item cart-drawer__summary-total">
                          <span>{t("cart.invoice.subtotal", locale.value)}</span>
                          <span>${subtotal.value.toFixed(2)}</span>
                        </div>
                        {empProvince.value ? (
                          <>
                            <div class="cart-drawer__summary-item">
                              <span>{taxLabel.value}</span>
                              <span>${(taxAmount.value ?? 0).toFixed(2)}</span>
                            </div>
                            <div class="cart-drawer__summary-item cart-drawer__summary-total">
                              <span>{t("cart.invoice.total", locale.value)}</span>
                              <span>${orderTotal.value.toFixed(2)}</span>
                            </div>
                          </>
                        ) : (
                          <div class="cart-drawer__summary-item">
                            <span>+ {t("cart.invoice.tax", locale.value)}</span>
                            <span>—</span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </Collapsible.Content>
              </Collapsible.Root>
              {cartCapMsg.value && (
                <p class="cart-drawer__cap-note checkout-cap-note" role="status">{cartCapMsg.value}</p>
              )}
              {/* "What you can order" — the role's allowance this season, with how
                  much of each cap the cart has used. */}
              <div class="cart-drawer__allowance checkout-allowance">
                <AllowancePanel portal={loginType.value} items={cart.items} />
              </div>
              <div class="checkout-modal__form">
                <h3 class="checkout-modal__form-title">{t("cart.orderdetails", locale.value)}</h3>
                <div class="checkout-modal__row">
                  <div class={`checkout-modal__field ${formTouched.value && !empFirstName.value.trim() ? "checkout-modal__field--error" : ""}`}>
                    <label>{t("cart.firstname", locale.value)}</label>
                    <input type="text" value={empFirstName.value} onInput$={(_, el) => { empFirstName.value = el.value; formError.value = ""; }} />
                  </div>
                  <div class={`checkout-modal__field ${formTouched.value && !empLastName.value.trim() ? "checkout-modal__field--error" : ""}`}>
                    <label>{t("cart.lastname", locale.value)}</label>
                    <input type="text" value={empLastName.value} onInput$={(_, el) => { empLastName.value = el.value; formError.value = ""; }} />
                  </div>
                </div>
                {/* Email + Phone share a row. */}
                <div class="checkout-modal__row">
                <div class={`checkout-modal__field ${formTouched.value && emailBad.value ? "checkout-modal__field--error" : ""}`}>
                  <label>{t("cart.email", locale.value)}</label>
                  <input type="email" onKeyDown$={(e, el) => { if (e.key === "Enter" && el.value.trim().toUpperCase() === "TEST-SELF") submitOrder(); }} value={empEmail.value} onInput$={(_, el) => { empEmail.value = el.value; formError.value = ""; }} />
                </div>
                <div class={`checkout-modal__field ${formTouched.value && phoneBad.value ? "checkout-modal__field--error" : ""}`}>
                  <label>{t("cart.phone", locale.value)}</label>
                  <input type="tel" value={empPhone.value} onInput$={(_, el) => { empPhone.value = el.value; formError.value = ""; }} />
                </div>
                </div>
                {/* Every order ships to one fixed address (not editable; the order
                    action enforces it too). */}
                <div class="checkout-modal__shipto">
                  <span class="checkout-modal__shipto-label">{locale.value === "fr" ? "Livrer à" : "Ship to"}</span>
                  <span class="checkout-modal__shipto-name">{empAddress1.value}</span>
                  <span>{empCity.value}, {empProvince.value} {empPostal.value}</span>
                </div>
              </div>

              {/* ---- Payment method ---- */}
              <div class="checkout-modal__pay">
                <h3 class="checkout-modal__form-title">{t("pay.title", locale.value)}</h3>
                {/* Tamarack accepts purchase-order checkout only — no gift card
                    or credit-card options. */}
                <div class={`checkout-modal__field ${formTouched.value && !empPO.value.trim() ? "checkout-modal__field--error" : ""}`}>
                  <label>{t("cart.po", locale.value)}</label>
                  <input type="text" onKeyDown$={(e, el) => { if (e.key === "Enter" && el.value.trim().toUpperCase() === "TEST-SELF") submitOrder(); }} value={empPO.value} onInput$={(_, el) => (empPO.value = el.value)} />
                </div>
              </div>
            </div>
            {formError.value && (
              <div class="cart-drawer__error" role="alert">{formError.value}</div>
            )}
            <div class="cart-drawer__footer">
              <span class="cart-drawer__total">
                {cartCount.value} {cartCount.value !== 1 ? t("cart.items", locale.value) : t("cart.item", locale.value)}{loginType.value !== "tech" && (empProvince.value ? ` — $${orderTotal.value.toFixed(2)}` : ` — $${subtotal.value.toFixed(2)} + ${t("cart.invoice.tax", locale.value).toLowerCase()}`)}
              </span>
              {/* Phones + tablets, cart step: go on to the checkout step. */}
              <Link href="/checkout/" class="btn btn--primary cart-drawer__to-checkout">
                {t("cart.checkout", locale.value)}
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5l7 7-7 7"/></svg>
              </Link>
              <button
                class={`btn btn--primary cart-drawer__order-btn ${!canPlaceOrder.value ? "cart-drawer__order-btn--disabled" : ""}`}
                disabled={submitting.value}
                aria-disabled={!canPlaceOrder.value}
                onClick$={submitOrder}
              >
                {submitting.value ? (
                  <>
                    <span class="btn-spinner" aria-hidden="true" />
                    {t("cart.placing", locale.value)}
                  </>
                ) : (
                  <>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
                    {t("cart.createorder", locale.value)}
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Order confirmation — same design as the old in-layout modal. */}
      <Modal.Root bind:show={orderSubmitted}>
        <Modal.Panel class="modal-overlay order-confirm-panel">
          <div class="modal order-confirm">
            <div class="order-confirm__badge" aria-hidden="true">
              <img class="order-confirm__brandmark" src="/footer-mark.png" alt="" width="311" height="247" />
              <svg class="order-confirm__check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
            </div>
            <h2 class="order-confirm__title">{t("order.title", locale.value)}</h2>
            <p class="order-confirm__text">{t("order.text", locale.value)}</p>
            {/* Plain <a> (full page load) so the app re-mounts and every signal
                (cart, this modal flag) resets cleanly. */}
            <a href="/" class="btn btn--primary order-confirm__btn">{t("order.continue", locale.value)}</a>
          </div>
        </Modal.Panel>
      </Modal.Root>

      {/* Order failure — as prominent as the success modal, instead of a hidden
          inline error. Retrying reuses the same idempotency key, so a resend
          can't create a duplicate order. */}
      <Modal.Root bind:show={showError}>
        <Modal.Panel class="modal-overlay">
          <div class="modal order-confirm order-confirm--error">
            <h2 class="order-confirm__title">{t("order.fail.title", locale.value)}</h2>
            <p class="order-confirm__text">{t("order.fail.text", locale.value)}</p>
            <div class="order-confirm__actions">
              <button
                type="button"
                class="btn btn--primary"
                onClick$={() => { showError.value = false; submitOrder(); }}
              >
                {t("order.fail.retry", locale.value)}
              </button>
            </div>
          </div>
        </Modal.Panel>
      </Modal.Root>
    </div>
  );
});

export const head: DocumentHead = {
  title: "Checkout — Tamarack Apparel",
  meta: [{ name: "robots", content: "noindex" }],
};
