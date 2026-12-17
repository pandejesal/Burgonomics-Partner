import { Link } from 'react-router-dom';
import { LegalLinks } from '../components/LegalLinks';

/**
 * Partner-facing Terms of Use / EULA (owner decision 2026-12-16).
 *
 * This is a B2B operator agreement for the Partner app, not the customer
 * ordering terms. Commercial terms (fees, commission, settlement cycle,
 * chargebacks) are deliberately NOT stated here: the separate franchise /
 * merchant agreement controls them, and inventing a number on this page would
 * create a promise nobody signed. Legal identity and contact facts match the
 * published Customer legal pages (PANCHTATVA FOODS trading as Burgonomics,
 * support@burgonomics.com, Ahmedabad, Gujarat jurisdiction).
 */

export const PARTNER_TERMS_EFFECTIVE_DATE = '16 December 2026';

const pageClass = 'min-h-screen bg-neutral-950 text-neutral-100 px-4 py-10 sm:px-6';
const articleClass = 'mx-auto max-w-3xl space-y-6 leading-relaxed';
const h1Class = 'text-2xl font-bold sm:text-3xl';
const h2Class = 'text-xl font-semibold';
const bodyClass = 'text-neutral-200';
const linkClass =
  'inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-white';

function BackLink() {
  return <Link className={linkClass} to="/login">Back to sign in</Link>;
}

export function TermsPage() {
  return (
    <main className={pageClass}>
      <article className={articleClass}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BackLink />
          <p className="text-sm text-neutral-300">Effective {PARTNER_TERMS_EFFECTIVE_DATE}</p>
        </div>

        <header className="space-y-3">
          <h1 className={h1Class}>Burgonomics Partner Terms of Use (EULA)</h1>
          <p className={bodyClass}>
            These terms govern use of the Burgonomics Partner application by restaurant operators and
            their authorized staff. They are an agreement between you and PANCHTATVA FOODS, trading as
            Burgonomics, Ahmedabad, Gujarat, India (&quot;Burgonomics&quot;, &quot;we&quot;,
            &quot;us&quot;). They do not replace a separate franchise, merchant or services agreement.
          </p>
        </header>

        <section className="space-y-3">
          <h2 className={h2Class}>1. Acceptance of these terms</h2>
          <p className={bodyClass}>
            By signing in to or using the Burgonomics Partner application, you confirm that you have read
            and agree to these terms on behalf of yourself and the operator organization you represent.
            If you are not authorized to accept them, or you do not agree, do not use the application.
            If these terms conflict with a signed franchise or merchant agreement, that agreement controls
            the commercial relationship, including fees and settlement.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>2. Eligibility, authority and account responsibility</h2>
          <p className={bodyClass}>
            The application is for business use by authorized operators, franchisees, outlet owners and
            their staff. You must be at least 18 years old and have authority to act for the outlet or
            organization whose data you access. Access is limited by role and assigned branches, and you
            must not attempt to exceed those limits.
          </p>
          <p className={bodyClass}>
            You are responsible for your account credentials and for all activity under your account.
            Keep credentials private, do not share them or use another person&apos;s login, and tell us
            promptly at <a className="underline" href="mailto:support@burgonomics.com">support@burgonomics.com</a>{' '}
            if you believe your account is compromised. Operational actions and audit records may be
            attributed to the signed-in account.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>3. Acceptable use</h2>
          <p className={bodyClass}>
            Use the application only for lawful restaurant operations: taking and fulfilling orders,
            managing stock, dispatching deliveries, handling settlements, supporting customers and
            performing the duties enabled by your role. You must not:
          </p>
          <ul className="list-disc space-y-2 pl-6 text-neutral-200">
            <li>access data, branches, accounts or functions you are not authorized to use;</li>
            <li>copy, scrape, export or transfer order, customer or staff data outside the operational purposes permitted by these terms;</li>
            <li>reverse engineer, probe, bypass, disable or interfere with the application, its security controls or its integrations;</li>
            <li>introduce malware, use automated tools to overload the service, or submit false, duplicate or fraudulent orders;</li>
            <li>use the application in breach of applicable law, food-safety obligations, payment-network rules or third-party provider terms.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>4. Operational data, confidentiality and personal data</h2>
          <p className={bodyClass}>
            The application gives authorized staff access to order details, customer contact information,
            delivery and payment status, inventory, staff and branch data. That access exists only so the
            outlet can take, prepare, deliver, support and account for its orders. Treat it as confidential
            information of Burgonomics, the operator and the customer.
          </p>
          <p className={bodyClass}>
            Use customer and staff personal data only for the lawful operational purpose for which it was
            shared. Do not sell it, use it for unrelated marketing, disclose it to unauthorized persons,
            or combine it with other datasets outside the operator&apos;s instructions. Apply reasonable
            safeguards to devices and accounts, and follow the Digital Personal Data Protection Act, 2023
            and other applicable law when handling personal data.
          </p>
          <p className={bodyClass}>
            Do not export personal data unless the operator is authorized to do so and the export is
            required for operations, audit or legal compliance. Retain records only for the period the
            applicable agreement and law require. If you suspect unauthorized access, disclosure or loss
            of personal data, notify us promptly at{' '}
            <a className="underline" href="mailto:support@burgonomics.com">support@burgonomics.com</a>.
            Our partner privacy policy explains what this application processes and how to make a privacy
            request.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>5. Third-party services and integrations</h2>
          <p className={bodyClass}>
            The application can connect to services operated by others, including Petpooja or another
            point-of-sale provider, Razorpay or another payment provider, courier and delivery partners,
            and Google Firebase for authentication, storage and notifications. Those services are
            controlled by their own providers and their own terms and privacy policies apply to them.
          </p>
          <p className={bodyClass}>
            We do not control and are not responsible for third-party availability, response times,
            charges, settlement timing, content, or changes to their interfaces. An integration may
            reject, delay or fail to acknowledge an order, payment or stock update, and you remain
            responsible for the manual operating procedures your outlet needs in that event. Do not enter
            provider credentials into tools or websites that Burgonomics has not approved, and do not
            share credentials between outlets.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>6. Fees, settlements, refunds and taxes</h2>
          <p className={bodyClass}>
            Fees, commission, settlement cycle, chargebacks, refund allocation, payment-provider charges
            and taxes are governed exclusively by the separate franchise or merchant agreement between
            the operator and Burgonomics. These terms do not create a fee obligation, do not set a
            commission or settlement rate, and do not override that agreement. Where the two conflict,
            the signed agreement controls the commercial terms.
          </p>
          <p className={bodyClass}>
            The operator is responsible for its own licences, including food-safety registration, staff
            compliance, pricing and tax configuration, and statutory records for its outlet. Customer
            cancellations, refunds and compensation are handled under the customer-facing terms, the
            applicable refund policy and applicable law; outlet staff must not promise a refund, credit
            or compensation that the operator is not authorized to give.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>7. Relationship with customer terms</h2>
          <p className={bodyClass}>
            Orders placed by customers are governed by the separate customer Terms of Use and privacy
            policy for the Burgonomics customer application. These partner terms do not create rights for
            customers, do not vary their statutory rights, and do not replace the operator&apos;s
            obligations to the customer. Outlet staff must present accurate menu, price, availability,
            allergen and delivery information, and must follow the order-acceptance and kitchen-ticket
            procedures configured for the outlet.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>8. Intellectual property</h2>
          <p className={bodyClass}>
            The application, the Burgonomics name and marks, and the software, designs and content
            provided through it are owned by or licensed to PANCHTATVA FOODS and its licensors. Subject
            to these terms and the applicable agreement, you receive a limited, revocable,
            non-exclusive, non-transferable licence to use the application for the operator&apos;s
            internal business operations. You must not copy, modify, distribute, sublicense or create
            derivative works from it except as allowed by law or by written permission.
          </p>
          <p className={bodyClass}>
            Menu images, descriptions and other material the operator uploads remain the
            operator&apos;s responsibility. The operator confirms it has the rights needed for that
            material and grants Burgonomics the licence needed to display and process it for operating
            the application. Feedback you provide may be used to improve the service without obligation
            to you.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>9. Availability, maintenance and changes</h2>
          <p className={bodyClass}>
            The application is provided as available. It may be interrupted by maintenance, network or
            device problems, third-party outages, security events or circumstances beyond our control.
            We do not promise uninterrupted or error-free operation, and we may change, add or remove
            features as the service develops.
          </p>
          <p className={bodyClass}>
            We may update these terms from time to time. The updated terms will be published in the
            application with their effective date. Continued use after that date means you accept the
            updated terms. If a change is material and you do not agree, stop using the application and
            contact your organization administrator.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>10. Suspension and termination</h2>
          <p className={bodyClass}>
            We may suspend or terminate access, in whole or in part, if we reasonably believe there is a
            security risk, misuse, a breach of these terms, non-payment or another material breach of
            the applicable agreement, or if required by law or by a provider. We may also suspend access
            to protect the application, customers or other operators. The operator may stop using the
            application at any time and ask its administrator to deactivate accounts.
          </p>
          <p className={bodyClass}>
            When access ends, the licence in these terms ends and you must stop using the application.
            Provisions that by their nature should survive, including confidentiality, intellectual
            property, disclaimers, limitation of liability and governing law, continue to apply. Data
            handling after termination follows the partner privacy policy and the applicable agreement.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>11. Disclaimers</h2>
          <p className={bodyClass}>
            To the maximum extent permitted by law, the application is provided &quot;as is&quot; and
            &quot;as available&quot;, without warranties of merchantability, fitness for a particular
            purpose, accuracy, availability or non-infringement. The application is an operational tool;
            it does not replace the operator&apos;s food-safety, tax, employment, licensing or
            customer-service obligations, and staff must verify order, stock, price and payment details
            before relying on them.
          </p>
          <p className={bodyClass}>
            Nothing in these terms excludes or limits a warranty, condition or right that applicable law
            does not allow to be excluded or limited.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>12. Limitation of liability</h2>
          <p className={bodyClass}>
            To the maximum extent permitted by law, neither party is liable for indirect, incidental,
            special, consequential or punitive loss, or for lost profits, revenue, goodwill, data or
            business interruption, arising from the application or these terms, even if the party was
            advised of the possibility.
          </p>
          <p className={bodyClass}>
            Our aggregate liability arising from the application or these terms is limited to the
            amounts paid by the operator for use of the application under the applicable agreement
            during the twelve months before the event giving rise to the claim. If the application is
            provided without a separate charge, that liability is limited to the minimum amount
            permitted by applicable law. Nothing in these terms limits liability that cannot lawfully be
            limited, including liability for fraud or wilful misconduct.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>13. Governing law and jurisdiction</h2>
          <p className={bodyClass}>
            These terms are governed by the laws of India. Subject to any mandatory provision of
            applicable law, disputes arising out of or relating to these terms or the application are
            subject to the exclusive jurisdiction of the courts at Ahmedabad, Gujarat, India.
          </p>
          <p className={bodyClass}>
            The counterparty to these terms is PANCHTATVA FOODS, trading as Burgonomics, Ahmedabad,
            Gujarat, India.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className={h2Class}>14. Contact</h2>
          <p className={bodyClass}>
            Questions about these terms or the application: email{' '}
            <a className="underline" href="mailto:support@burgonomics.com">support@burgonomics.com</a>.
            Include your operator account, outlet and a description of the issue; never send your
            password or payment credentials. Privacy and data requests follow the partner privacy
            policy.
          </p>
          <p className={bodyClass}>
            Effective date: {PARTNER_TERMS_EFFECTIVE_DATE}. These terms replace any earlier partner
            terms of use published for this application.
          </p>
        </section>

        <LegalLinks />
        <BackLink />
      </article>
    </main>
  );
}
