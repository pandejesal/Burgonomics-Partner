import { Link } from 'react-router-dom';
import { LegalLinks } from '../components/LegalLinks';

const pageClass = 'min-h-screen bg-neutral-950 text-neutral-100 px-6 py-10';
export function PrivacyPage() {
  return <main className={pageClass}><article className="mx-auto max-w-2xl space-y-6 leading-relaxed">
    <h1 className="text-2xl font-bold">Burgonomics Partner privacy policy</h1>
    <p>Burgonomics Partner is an internal operations app operated by Panchtatva Foods (trading as Burgonomics) for authorized restaurant staff. This notice explains what information the app processes for operator accounts and customer orders. Customer ordering is covered separately by the Customer app privacy policy.</p>
    <h2 className="text-xl font-semibold">Operator account information</h2>
    <p>We process your name, staff email address, user ID, assigned role and branches, and any phone number associated with your operator profile. Firebase Authentication and the app backend use these details to sign you in and enforce role and branch access. Device notification tokens and notification preferences are used to deliver operational alerts. Operational actions, ticket messages and audit entries you submit are associated with your account.</p>
    <h2 className="text-xl font-semibold">Customer order information available to operators</h2>
    <p>To run the kitchen, dispatch, refunds and customer support, authorized operators can see order details such as order and payment references, items, purchase/order history, customer name, phone number, delivery address and drop-off coordinates, and support-ticket content. This information comes from customer orders and support requests; the Partner app does not independently scan your device GPS, camera or photos. Use this information only for authorized operational work and do not disclose it for unrelated purposes.</p>
    <h2 className="text-xl font-semibold">Service providers and sharing</h2>
    <p>Google Firebase provides authentication, data storage, app integrity checks and push notifications. Razorpay processes payment and refund references. Petpooja processes kitchen/POS tickets and menu data, and enabled courier partners receive the delivery details needed to collect and deliver an order. These providers process information for operational and legal purposes under their agreements with us. The app does not include advertising or analytics tracking and does not collect advertising identifiers.</p>
    <h2 className="text-xl font-semibold">Retention, security and your choices</h2>
    <p>Order, invoice, ticket and audit records are kept as long as the business needs them and as required by Indian tax, accounting and legal obligations, including statutory GST invoice retention, and are then deleted or anonymised. Access is restricted by role and branch permissions and secured in transit with HTTPS. Notification permission is optional and can be changed in device settings. You can delete your own staff account in the app from Settings → Delete my account (you will be asked to confirm your password), or ask your organization administrator for access changes.</p>
    <h2 className="text-xl font-semibold">Account and privacy requests</h2>
    <p>For privacy, access, correction or deletion requests, email <a className="underline" href="mailto:support@burgonomics.com">support@burgonomics.com</a> and identify your operator account and organization; do not send your password. You may also use the in-app account deletion option or contact your organization administrator. We may need to verify your identity before completing a request.</p>
    <LegalLinks />
    <Link className="inline-flex min-h-11 items-center underline focus-visible:outline-2 focus-visible:outline-white" to="/login">Back to sign in</Link>
  </article></main>;
}

export function SupportPage() {
  return <main className={pageClass}><section className="mx-auto max-w-2xl space-y-6 leading-relaxed">
    <h1 className="text-2xl font-bold">Partner support</h1>
    <p>For account access or operational help, contact your organization administrator or email <a className="underline" href="mailto:support@burgonomics.com">support@burgonomics.com</a>. Include your branch and a description of the issue, never your password or payment credentials.</p>
    <Link className="inline-flex min-h-11 items-center underline focus-visible:outline-2 focus-visible:outline-white" to="/tickets">Open support tickets (sign-in required)</Link>
    <LegalLinks />
    <Link className="inline-flex min-h-11 items-center underline focus-visible:outline-2 focus-visible:outline-white" to="/login">Back to sign in</Link>
  </section></main>;
}
