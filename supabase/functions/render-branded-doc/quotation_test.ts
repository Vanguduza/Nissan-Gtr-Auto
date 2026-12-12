import assert from "node:assert/strict";
import { PDFDocument } from "npm:pdf-lib@1.17.1";

Deno.test("quotation handler uses the staff JWT and renders the database payload", async () => {
  const quoteId = "d0000000-0000-4000-8000-000000000011";
  const userId = "d0000000-0000-4000-8000-000000000012";
  const staffToken = "Bearer fixture-staff";
  let handler: Deno.ServeHandler<Deno.NetAddr> | undefined;
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  const previousUrl = Deno.env.get("SUPABASE_URL");
  const previousKey = Deno.env.get("SUPABASE_ANON_KEY");
  const quoteRequests: string[] = [];
  Deno.env.set("SUPABASE_URL", "https://fixture.invalid");
  Deno.env.set("SUPABASE_ANON_KEY", "fixture-key");
  Deno.serve = ((callback: Deno.ServeHandler<Deno.NetAddr>) => {
    handler = callback;
  }) as typeof Deno.serve;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://fixture.invalid");
    switch (url.pathname) {
      case "/auth/v1/user":
        return Response.json({
          id: userId,
          aud: "authenticated",
          role: "authenticated",
          app_metadata: {},
          user_metadata: {},
        });
      case "/rest/v1/rpc/is_staff":
        return Response.json(
          request.headers.get("Authorization") === staffToken,
        );
      case "/rest/v1/rpc/get_my_gtr_shared_quotation":
        if (request.headers.get("Authorization") !== "Bearer fixture-owner") {
          return Response.json(null);
        }
        // Same document shape as the staff projection.
        break;
      case "/rest/v1/rpc/get_pos_quotation_document":
        assert.equal(request.headers.get("Authorization"), staffToken);
        break;
      default:
        throw new Error("Unexpected external request");
    }
    assert.deepEqual(await request.json(), { p_quotation_id: quoteId });
    quoteRequests.push(quoteId);
    return Response.json({
      number: "QT-DB-ONLY",
      currency: "USD",
      issuedOn: "2026-12-12",
      validUntil: "2026-12-19",
      status: "issued",
      customer: null,
      total: "42.00",
      lines: [{
        description: "Fixture filter",
        quantity: "2",
        unitPrice: "21.00",
        amount: "42.00",
      }],
    });
  };
  try {
    await import("./index.ts");
    assert.ok(handler);
    const invoke = async (
      authorization: string,
      quotationId: string,
      kind = "quotation",
    ) => {
      return await handler!(
        new Request("https://fixture.invalid/functions/v1/render-branded-doc", {
          method: "POST",
          headers: {
            Authorization: authorization,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            kind,
            quotationId,
            number: "QT-INJECTED",
            total: "1.00",
            lines: [],
          }),
        }),
        {} as Deno.ServeHandlerInfo<Deno.NetAddr>,
      );
    };
    assert.equal(
      (await invoke("Bearer fixture-customer", quoteId)).status,
      403,
    );
    assert.equal((await invoke(staffToken, "not-a-uuid")).status, 400);
    assert.deepEqual(quoteRequests, []);
    const response = await invoke(staffToken, quoteId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "application/pdf");
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const pdf = await PDFDocument.load(await response.arrayBuffer());
    assert.equal(pdf.getTitle(), "Quotation QT-DB-ONLY");
    assert.deepEqual(quoteRequests, [quoteId]);
    assert.equal(
      (await invoke("Bearer fixture-customer", quoteId, "customer_quotation"))
        .status,
      404,
    );
    const customerCopy = await invoke(
      "Bearer fixture-owner",
      quoteId,
      "customer_quotation",
    );
    assert.equal(customerCopy.status, 200);
    assert.equal(
      customerCopy.headers.get("Cache-Control"),
      "private, no-store",
    );
    assert.equal(
      (await PDFDocument.load(await customerCopy.arrayBuffer())).getTitle(),
      "Quotation QT-DB-ONLY",
    );
    assert.deepEqual(quoteRequests, [quoteId, quoteId]);
  } finally {
    Deno.serve = originalServe;
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) Deno.env.delete("SUPABASE_URL");
    else Deno.env.set("SUPABASE_URL", previousUrl);
    if (previousKey === undefined) Deno.env.delete("SUPABASE_ANON_KEY");
    else Deno.env.set("SUPABASE_ANON_KEY", previousKey);
  }
});
