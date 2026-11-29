// /checkout is the same page as /cart: on phones and tablets it's the checkout
// step (the form, with the order summary collapsed above it); on desktop both
// routes show the cart and the form side by side. The payment-return pages
// (/checkout/success, /checkout/cancelled) are their own routes.
export { default, head } from "../cart/index";
