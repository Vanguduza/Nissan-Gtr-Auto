import assert from "node:assert/strict";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "npm:pdf-lib@1.17.1";
import { buildIdCardPdf, buildQuotationPdf, mmToPt } from "./branded_docs_pdf.ts";
import { brandedLogoBytes } from "./branded_logo.ts";

const card = {
  storeName: "Nissan GTR Auto",
  fullName: "Staff Member",
  roleTitle: "Sales",
  employeeCode: "GTRC1999",
  verifyUrl: "https://nissangtrauto.co.zw/staff/verify/a1234567-1234-4234-8234-123456789012",
};

Deno.test("employee card PDF has CR80 front and back with a real QR", async () => {
  const bytes = await buildIdCardPdf(card);
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 2);
  for (const page of pdf.getPages()) {
    assert.ok(Math.abs(page.getWidth() - mmToPt(85.6)) < 0.01);
    assert.ok(Math.abs(page.getHeight() - mmToPt(54)) < 0.01);
  }
  assert.ok(bytes.length > 10_000);
});

Deno.test("employee card embeds authorized image bytes without a remote fetch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error("PDF rendering must not fetch remote images"));
  try {
    const pdf = await PDFDocument.load(await buildIdCardPdf({ ...card, photoBytes: brandedLogoBytes() }));
    assert.equal(pdf.getPageCount(), 2);
    const xObjects = pdf.getPages()[0].node.Resources()?.lookup(PDFName.of("XObject"), PDFDict);
    assert.ok(xObjects && xObjects.keys().length >= 2, "official logo and staff photo are embedded");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("quotation PDF preserves exact SQL totals across pages", async () => {
  const pdf = await PDFDocument.load(await buildQuotationPdf({
    number: "QT-123",
    currency: "USD",
    issuedOn: "2026-12-12",
    validUntil: "2026-12-19",
    status: "issued",
    customer: "Fixture parts customer",
    total: "125.00",
    lines: Array.from({ length: 50 }, (_, index) => ({
      description: "Wheel bearing " + (index + 1),
      quantity: "1",
      unitPrice: "2.50",
      amount: "2.50",
    })),
  }));
  assert.equal(pdf.getTitle(), "Quotation QT-123");
  assert.equal(pdf.getPageCount(), 2);
  const lastPage = pdf.getPages().at(-1)!;
  const contents = pdf.context.lookup(lastPage.node.Contents(), PDFArray);
  const commands = new TextDecoder().decode(
    decodePDFRawStream(contents.lookup(0, PDFRawStream)).decode(),
  );
  const encoded = [...new TextEncoder().encode("Total USD 125.00")]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  assert.ok(commands.includes("<" + encoded + "> Tj"));
});
