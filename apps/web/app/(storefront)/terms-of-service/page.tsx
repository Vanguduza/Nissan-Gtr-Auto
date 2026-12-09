import Link from "next/link";
import styles from "../page.module.css";

export const metadata = {
  title: "Terms of service",
  description: "Terms for the Nissan GTR Auto online storefront and customer services.",
};

export default function TermsOfServicePage() {
  return (
    <article className={styles.page} aria-labelledby="terms-title">
      <h1 id="terms-title" className={styles.title}>Terms of service</h1>
      <p>Effective 9 December 2026</p>
      <p>These terms apply to Nissan GTR Auto’s online spare-parts storefront, customer accounts, vehicle fitment search, trade enquiries, quotes and order services in Zimbabwe. Please read them together with our <Link href="/privacy-policy">privacy policy</Link>.</p>

      <h2>Accounts and access</h2>
      <p>Provide accurate account and order information and protect your login credentials. Google sign-in is an optional means of authenticating a customer account; Google’s own terms apply to your Google account. A customer login does not authorize access to staff, supplier or administrative systems. Notify us if you suspect unauthorized access.</p>

      <h2>Products, prices and fitment</h2>
      <p>Catalogue descriptions, illustrations, part numbers, stock quantities and fitment guidance assist product selection. Confirm the correct specification for your vehicle before ordering or installation; ask the parts counter if uncertain. Availability, quotations and delivery estimates may change. Review the displayed price, currency, applicable charges and order details before completing a purchase.</p>

      <h2>Orders and payment</h2>
      <p>Orders and stock reservations are subject to availability and confirmation. Use the payment methods offered at checkout or agreed with the counter. Payment is recognized when verified through the appropriate payment or accounting process. Do not provide a payment PIN or online banking password to our staff or through chat. Keep your order reference and receipt.</p>

      <h2>Delivery, collection and returns</h2>
      <p>Provide accurate delivery or collection details and check your order on receipt. Delivery arrangements and charges are those communicated with your order. For a wrong, damaged, defective or unsuitable item, contact us or use the returns feature in My Account, with your invoice and details of the issue. Returns and remedies are handled in accordance with the applicable transaction terms and consumer protection law; nothing in these terms removes a statutory consumer right.</p>

      <h2>Acceptable use</h2>
      <p>Do not misuse the service, submit fraudulent orders, interfere with security, access another person’s data or attempt to access restricted staff functionality. We may restrict access to protect users and systems or respond to unlawful activity, subject to applicable law.</p>

      <h2>Third-party services</h2>
      <p>Google sign-in, payment services, WhatsApp and other linked services may have their own terms and privacy policies. We remain responsible for our own obligations relating to the sale of goods and the services we provide.</p>

      <h2>Applicable law and contact</h2>
      <p>These terms are governed by the applicable laws of Zimbabwe. Nothing here excludes obligations or liability that cannot lawfully be excluded. If you have a question, complaint or dispute, contact Nissan GTR Auto through the <Link href="/contact">contact page</Link> so we can assist. We may update these terms for future use of the service; changes do not remove rights arising from an earlier transaction.</p>
    </article>
  );
}
