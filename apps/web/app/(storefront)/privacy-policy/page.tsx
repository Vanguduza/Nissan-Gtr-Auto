import Link from "next/link";
import styles from "../page.module.css";

export const metadata = {
  title: "Privacy policy",
  description: "How Nissan GTR Auto handles personal information and Google sign-in data.",
};

export default function PrivacyPolicyPage() {
  return (
    <article className={styles.page} aria-labelledby="privacy-title">
      <h1 id="privacy-title" className={styles.title}>Privacy policy</h1>
      <p>Effective 9 December 2026</p>
      <p>Nissan GTR Auto operates a Zimbabwean spare-parts storefront, customer accounts, vehicle fitment search, trade enquiries and order services. This notice explains how we handle personal information when you use these services.</p>

      <h2>Information we collect</h2>
      <p>We process information you provide when you register, sign in, contact us or place an order, including name, email, telephone number, account details, vehicle and fitment information, delivery and billing addresses, order and payment records, returns, messages and preferences. Technical information such as session identifiers, device or browser details and service logs may be processed to operate and protect the service.</p>

      <h2>Sign in with Google</h2>
      <p>If you choose Google sign-in, we request only the standard OpenID Connect identity, email and profile permissions. Google provides an account identifier, email address and basic profile information, such as your name and profile picture if available. We use this information to authenticate you, create or link your customer account, maintain account security and provide account-related functionality. Google sign-in does not give us your Google password, Gmail messages, Drive files, contacts or other Google account content.</p>
      <p>We do not sell Google user data, use it for advertising profiles or use it to train AI models. We do not transfer Google user data except as necessary to provide or secure the sign-in and account service, comply with law, or with your specific authorization. We handle Google user data in accordance with the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including applicable Limited Use requirements.</p>

      <h2>How we use information</h2>
      <p>We use personal information to provide accounts, verify identity, identify suitable parts, manage stock enquiries and quotes, process purchases and receipts, coordinate delivery and collection, handle returns and support, maintain business records, prevent misuse and comply with legal obligations. Where permission is required for a separate purpose, we will seek it. You may object to direct marketing.</p>

      <h2>Service providers and disclosures</h2>
      <p>Our application uses a self-hosted Supabase authentication and application backend. Website hosting, authentication, communications, payment and delivery providers may process information needed for their particular services. For example, payment processors may receive transaction details and delivery providers may receive the contact and address details needed for an order. If you choose to contact us through WhatsApp, that service is also subject to its own privacy policy. We restrict access to information to the people and providers who need it for an authorized purpose. Service providers may operate outside Zimbabwe; applicable safeguards and legal requirements govern such transfers.</p>

      <h2>Storage, security and retention</h2>
      <p>We use HTTPS for production communications, authenticated accounts and access controls to protect information. No online service is completely risk-free. We retain personal information while it is needed for the account or transaction, and thereafter as necessary for accounting, legal obligations, fraud prevention or resolution of disputes. When information is no longer needed, it should be deleted or de-identified, subject to lawful retention requirements and backup lifecycles.</p>

      <h2>Cookies and browser storage</h2>
      <p>We use session cookies and browser storage for essential functionality, including sign-in, security, cart continuity, saved preferences and vehicle selection. You can manage these through your browser, but disabling them may prevent some features from functioning.</p>

      <h2>Your choices and rights</h2>
      <p>You may request access to, correction of or deletion of your personal information, object to certain processing, or withdraw consent where processing relies on consent, subject to applicable law and necessary retention. You can manage account details and saved information in My Account. To request account closure or deletion of your Google-linked account data, contact us through the <Link href="/contact">contact page</Link>. We may verify your identity before acting. You can also revoke Google sign-in access in your <a href="https://myaccount.google.com/connections">Google Account connections</a>; revocation does not by itself delete information already stored in your Nissan GTR Auto account.</p>
      <p>For privacy enquiries or complaints, contact Nissan GTR Auto through our <Link href="/contact">contact page</Link>, including the Harare parts counter or WhatsApp channel. You may also contact Zimbabwe’s Data Protection Authority, POTRAZ, at <a href="https://www.potraz.gov.zw/">potraz.gov.zw</a>.</p>
      <p>We will update this notice when our practices change. See also our <Link href="/terms-of-service">terms of service</Link>.</p>
    </article>
  );
}
