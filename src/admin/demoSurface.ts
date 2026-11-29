/**
 * Demo-only admin boards (E9, session 20261129).
 *
 * `AdminPaymentDetailsPage` renders an in-memory fixture ledger
 * (`admin/pages/paymentsData.ts`) and `AdminReconciliationPage` seeds its
 * duplicate-payment queue from the same store. Both were reachable in a
 * PRODUCTION build, so a brand admin could open `/admin/payments/:id` and see a
 * fabricated captured payment with customer contact data, or `/admin/reconciliation`
 * and see fabricated 98%/91% duplicate matches presented as operational rows.
 * A "Demo fixture" label does not make fixture money safe to show to an operator.
 *
 * The judgement is made on the BUNDLE, not on a dev flag being present: Vite
 * inlines `import.meta.env.PROD` as `true` in a production build and false (or
 * absent) everywhere else, so only a real production bundle is blocked. That
 * keeps test and dev renders working while making the production case
 * impossible to get wrong by omission.
 */
export function demoFixturesAllowed(production: boolean | undefined): boolean {
  return production !== true;
}
