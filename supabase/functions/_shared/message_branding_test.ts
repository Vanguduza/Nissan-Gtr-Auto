import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { buildBrandedEmailHtml, escapeHtml } from "./branded_email.ts";
import { getBrevoSendConfig, sendBrevoEmail } from "./brevo_send.ts";
import { getEmailSendConfig, sendEmail } from "./email_send.ts";
import {
  brandSmsText,
  brandWhatsAppText,
  COMPANY_CONTACT_VCARD_URL,
  COMPANY_LOGO_URL,
  COMPANY_NAME,
  formatEmailSender,
  sanitizeHeaderValue,
} from "./message_branding.ts";

async function withFetch(mock: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

function withEnv(vars: Record<string, string | undefined>, run: () => void) {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, Deno.env.get(k));
    if (v === undefined) Deno.env.delete(k);
    else Deno.env.set(k, v);
  }
  try {
    run();
  } finally {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

Deno.test("brandSmsText upgrades GTR Auto, avoids double prefix, and respects maxLen", () => {
  assertEquals(
    brandSmsText("GTR Auto: Your order is out for delivery."),
    "Nissan GTR Auto: Your order is out for delivery.",
  );
  assertEquals(
    brandSmsText("GTR Auto HRE Sale INV-1."),
    "Nissan GTR Auto HRE Sale INV-1.",
  );
  assertEquals(
    brandSmsText("Your verification code is 123456."),
    "Nissan GTR Auto: Your verification code is 123456.",
  );
  assertEquals(
    brandSmsText("Nissan GTR Auto verification code: 123456."),
    "Nissan GTR Auto verification code: 123456.",
  );
  assertEquals(brandSmsText("   "), "");
  assertEquals(brandSmsText("Nissan GTR Auto: 1234567890", 15).length, 15);
});

Deno.test("brandWhatsAppText upgrades GTR Auto, bolds lead label, and keeps trailing route", () => {
  assertEquals(
    brandWhatsAppText("GTR Auto HRE Sale 123\nhttps://www.nissangtrauto.co.zw/receipts/abc"),
    "*Nissan GTR Auto* HRE Sale 123\nhttps://www.nissangtrauto.co.zw/receipts/abc",
  );
  assertEquals(
    brandWhatsAppText("Nissan GTR Auto — Finance report\nPeriod: 2026-12-01"),
    "*Nissan GTR Auto* — Finance report\nPeriod: 2026-12-01",
  );
  assertEquals(
    brandWhatsAppText("*Nissan GTR Auto*\nAlready formatted"),
    "*Nissan GTR Auto*\nAlready formatted",
  );
  const routed = brandWhatsAppText(
    "You can check orders at:\nhttps://www.nissangtrauto.co.zw/account/orders",
  );
  assertEquals(routed.startsWith("*Nissan GTR Auto*\n"), true);
  assertEquals(
    routed.split("\n").at(-1),
    "https://www.nissangtrauto.co.zw/account/orders",
  );
  assertEquals(brandWhatsAppText("Check stock now", 12).length, 12);
});

Deno.test("formatEmailSender adds display name, preserves formatted headers, and strips CR/LF", () => {
  assertEquals(
    formatEmailSender("receipts@nissangtrauto.co.zw"),
    "Nissan GTR Auto <receipts@nissangtrauto.co.zw>",
  );
  assertEquals(
    formatEmailSender("Custom Desk <desk@nissangtrauto.co.zw>"),
    "Custom Desk <desk@nissangtrauto.co.zw>",
  );
  assertEquals(
    formatEmailSender(
      "orders@nissangtrauto.co.zw\r\nBcc: evil@example.invalid",
      'Parts "Dept"\r\n<Evil>',
    ),
    "Parts Dept Evil <orders@nissangtrauto.co.zw Bcc: evil@example.invalid>",
  );
  assertEquals(sanitizeHeaderValue("  a\r\n\tb  "), "a b");
});

Deno.test("sendEmail formats bare sender, passes html and reply_to", async () => {
  const sentBodies: Record<string, unknown>[] = [];
  await withFetch(async (_input, init) => {
    sentBodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "email-msg-1" }), { status: 200 });
  }, async () => {
    withEnv({
      EMAIL_API_KEY: "test-email-key",
      EMAIL_FROM: "receipts@nissangtrauto.co.zw",
      EMAIL_FROM_NAME: undefined,
      EMAIL_REPLY_TO: "support@nissangtrauto.co.zw",
      EMAIL_API_BASE: "https://email.example.test",
      REPORT_FROM_EMAIL: undefined,
    }, () => {
      const cfg = getEmailSendConfig();
      assertEquals(cfg?.from, "Nissan GTR Auto <receipts@nissangtrauto.co.zw>");
      assertEquals(cfg?.replyTo, "support@nissangtrauto.co.zw");
    });

    const res = await sendEmail(
      {
        apiKey: "test-email-key",
        from: "receipts@nissangtrauto.co.zw",
        baseUrl: "https://email.example.test",
        replyTo: "support@nissangtrauto.co.zw",
      },
      {
        to: "customer@example.test",
        subject: "Receipt",
        text: "Plain text",
        html: "<p>Branded</p>",
      },
    );
    assertEquals(res.messageId, "email-msg-1");
  });

  const sentBody = sentBodies[0];
  assertEquals(sentBody?.from, "Nissan GTR Auto <receipts@nissangtrauto.co.zw>");
  assertEquals(sentBody?.html, "<p>Branded</p>");
  assertEquals(sentBody?.reply_to, "support@nissangtrauto.co.zw");
});

Deno.test("sendBrevoEmail defaults sender.name to Nissan GTR Auto and passes htmlContent and replyTo", async () => {
  const sentBodies: Record<string, unknown>[] = [];
  withEnv({
    BREVO_API_KEY: "test-brevo-key",
    BREVO_FROM_EMAIL: "offers@nissangtrauto.co.zw",
    BREVO_FROM_NAME: undefined,
    BREVO_REPLY_TO: "sales@nissangtrauto.co.zw",
    BREVO_API_BASE: "https://brevo.example.test",
  }, () => {
    const cfg = getBrevoSendConfig();
    assertEquals(cfg?.fromName, COMPANY_NAME);
    assertEquals(cfg?.replyTo, "sales@nissangtrauto.co.zw");
  });

  await withFetch(async (_input, init) => {
    sentBodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messageId: "<brevo-1>" }), {
      status: 201,
    });
  }, async () => {
    const res = await sendBrevoEmail(
      {
        apiKey: "test-brevo-key",
        fromEmail: "offers@nissangtrauto.co.zw",
        fromName: "",
        baseUrl: "https://brevo.example.test",
        replyTo: "sales@nissangtrauto.co.zw",
      },
      {
        to: "customer@example.test",
        subject: "Promo",
        text: "Plain text",
        html: "<p>Promo HTML</p>",
      },
    );
    assertEquals(res.messageId, "<brevo-1>");
  });

  const sentBody = sentBodies[0];
  assertEquals(sentBody?.sender, {
    email: "offers@nissangtrauto.co.zw",
    name: "Nissan GTR Auto",
  });
  assertEquals(sentBody?.htmlContent, "<p>Promo HTML</p>");
  assertEquals(sentBody?.replyTo, { email: "sales@nissangtrauto.co.zw" });
});

Deno.test("buildBrandedEmailHtml includes branding, escapes HTML, and blocks non-HTTPS actionUrl", () => {
  const html = buildBrandedEmailHtml({
    title: 'Receipt <script>alert(1)</script>',
    bodyText: 'Hello <b>Customer</b>\nLine 2\n\nSecond paragraph',
    actionLabel: 'View <Receipt>',
    actionUrl: "https://www.nissangtrauto.co.zw/receipts/tok123",
  });
  assertStringIncludes(html, COMPANY_LOGO_URL);
  assertStringIncludes(html, COMPANY_CONTACT_VCARD_URL);
  assertStringIncludes(html, "Nissan GTR Auto");
  assertStringIncludes(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
  assertStringIncludes(html, "Hello &lt;b&gt;Customer&lt;/b&gt;<br />Line 2");
  assertStringIncludes(
    html,
    'href="https://www.nissangtrauto.co.zw/receipts/tok123"',
  );
  assertEquals(html.includes("<script>"), false);

  const blocked = buildBrandedEmailHtml({
    title: "Unsafe link test",
    bodyText: "Body",
    actionLabel: "Click",
    actionUrl: "javascript:alert(1)",
  });
  assertEquals(blocked.includes("javascript:"), false);
  assertEquals(blocked.includes(">Click</a>"), false);
  assertEquals(escapeHtml(`a&b"c'd<e>`), "a&amp;b&quot;c&#39;d&lt;e&gt;");
});
