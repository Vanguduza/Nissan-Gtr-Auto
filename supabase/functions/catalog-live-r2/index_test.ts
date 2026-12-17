import { assert, assertEquals } from "jsr:@std/assert@1";

Deno.test("fitment endpoint binds decisions to the requested published shard", async () => {
  const config = {
    SUPABASE_URL: "https://catalog-db.fixture.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    SUPABASE_ANON_KEY: "fixture-anon",
    CLOUDFLARE_ACCOUNT_ID: "fixture-account",
    CLOUDFLARE_R2_ACCESS_KEY_ID: "fixture-access",
    CLOUDFLARE_R2_SECRET_ACCESS_KEY: "fixture-secret",
    CLOUDFLARE_R2_BUCKET: "fixture-bucket",
    CLOUDFLARE_R2_ENDPOINT: "https://catalog-objects.fixture.invalid",
  };
  const env = new Map(
    Object.keys(config).map((key) => [key, Deno.env.get(key)]),
  );
  for (const [key, value] of Object.entries(config)) Deno.env.set(key, value);

  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  let handler!: (request: Request) => Response | Promise<Response>;
  let complete: boolean | undefined = true;
  let objectUnavailable = false;
  try {
    Deno.serve = ((callback: typeof handler) => {
      handler = callback;
    }) as unknown as typeof Deno.serve;
    await import("./index.ts");
    Deno.serve = originalServe;
    globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === config.SUPABASE_URL) {
        if (url.pathname === "/auth/v1/user") {
          assertEquals(
            request.headers.get("Authorization"),
            "Bearer fixture-customer",
          );
          return Promise.resolve(
            Response.json({ id: "00000000-0000-4000-8000-000000000001" }),
          );
        }
        if (url.pathname === "/rest/v1/catalog_releases") {
          assertEquals(url.searchParams.get("is_current"), "eq.true");
          return Promise.resolve(
            Response.json({
              id: "fixture-release-id",
              version: "fixture-release",
              bucket_name: config.CLOUDFLARE_R2_BUCKET,
            }),
          );
        }
        if (url.pathname === "/rest/v1/catalog_r2_serving_objects") {
          assertEquals(
            url.searchParams.get("release_id"),
            "eq.fixture-release-id",
          );
          assertEquals(url.searchParams.get("scope_key"), "eq.fixture-vehicle");
          assertEquals(
            url.searchParams.get("object_kind"),
            "eq.vehicle_fitment",
          );
          return Promise.resolve(Response.json({
            object_key: "fixtures/vehicle-fitment.json",
            row_count: 1,
            metadata: { complete },
          }));
        }
      }
      if (url.hostname.endsWith("catalog-objects.fixture.invalid")) {
        assert(url.pathname.endsWith("/fixtures/vehicle-fitment.json"));
        assert(url.searchParams.has("X-Amz-Signature"));
        return Promise.resolve(
          objectUnavailable
            ? new Response(null, { status: 503 })
            : Response.json([{
              display_oem_number: "15208-65F0E",
              section_id: "fixture-section",
            }]),
        );
      }
      throw Error("Fixture received an unexpected request");
    };

    const check = (oem: string, token: string | null = "fixture-customer") =>
      handler(
        new Request(
          "https://catalog.fixture.invalid/fitment-check?vehicle_id=fixture-vehicle&oem=" +
            oem,
          { headers: token ? { Authorization: "Bearer " + token } : {} },
        ),
      );

    assertEquals((await check("15208-65F0E", null)).status, 401);
    assertEquals(await (await check("15208-65F0E")).json(), {
      source: "r2_epc",
      fitment: {
        status: "VERIFIED_FIT",
        release: "fixture-release",
        section_id: "fixture-section",
        diagram_id: null,
      },
    });
    assertEquals(await (await check("12345")).json(), {
      source: "r2_epc",
      fitment: {
        status: "VERIFIED_NOT_FIT",
        release: "fixture-release",
        coverage: "complete",
      },
    });
    complete = undefined;
    assertEquals(await (await check("12345")).json(), {
      source: "r2_epc",
      fitment: { status: "FITMENT_UNRESOLVED", release: "fixture-release" },
    });
    objectUnavailable = true;
    const unavailable = await check("12345");
    assertEquals(unavailable.status, 503);
    assertEquals(await unavailable.json(), {
      error: "catalog fitment lookup unavailable",
    });
  } finally {
    Deno.serve = originalServe;
    globalThis.fetch = originalFetch;
    for (const [key, value] of env) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
