import React from "react";
import { BrandOnlyRouteGate, BrandOnlyUnavailable } from "./BrandOnlyAccess";

/**
 * Money surfaces use the shared brand-only gate (`admin.developer`), so this
 * module is now a thin, money-worded wrapper over BrandOnlyAccess. The
 * permission source lives in one place; new brand-only pages reuse
 * BrandOnlyRouteGate instead of copying another gate.
 */
export { useBrandOnlyAccess as useBrandMoneyAccess } from "./BrandOnlyAccess";

const MONEY_TITLE = "This money view is unavailable for this role";
const MONEY_DESCRIPTION =
  "Refunds, reconciliation and payment health are brand-only surfaces. " +
  "Your role keeps the order and outlet operations in the Control Room.";

/** Honest fail-closed state: no data, no money actions, no silent empty board. */
export function BrandMoneyUnavailable(): React.ReactElement {
  return <BrandOnlyUnavailable title={MONEY_TITLE} description={MONEY_DESCRIPTION} />;
}

/** Pathless layout route: blocks the Outlet before a money page can mount. */
export const BrandMoneyRouteGate: React.FC = () => (
  <BrandOnlyRouteGate title={MONEY_TITLE} description={MONEY_DESCRIPTION} />
);
