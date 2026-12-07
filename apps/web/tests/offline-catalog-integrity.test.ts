import assert from "node:assert/strict";
import { test } from "node:test";
import { OfflineCatalog } from "../lib/pos/offline/catalog";
import { OFFLINE_FORMAT, sha256Hex, type BundleManifest } from "../lib/pos/offline/format";
import { MemoryBundleStorage } from "../lib/pos/offline/storage";

const bytes = new Uint8Array([11, 22, 33, 44]);
const different = new Uint8Array([44, 33, 22, 11]);
const second = new Uint8Array([50, 60, 70]);

async function fixture() {
  const storage = new MemoryBundleStorage();
  const files = {
    "pack-0000.bin": bytes,
    "pack-0001.bin": second,
  };
  const makeManifest = async (build: string): Promise<BundleManifest> => ({
    format: OFFLINE_FORMAT, maker: "nissan", release: build, build,
    built_at: "2026-01-01T00:00:00Z", route_buckets: 64,
    counts: { vehicles: 0, vehicle_shards: 0, diagrams: 0, diagram_images: 0 },
    total_bytes: bytes.length + second.length,
    files: await Promise.all(Object.entries(files).map(async ([path, value]) => ({
      path, kind: "pack" as const, bytes: value.length, sha256: await sha256Hex(value),
      url: "https://fixture.invalid/" + path,
    }))),
  });
  let manifest = await makeManifest("first");
  let onStock: (() => Promise<void>) | undefined;
  const requests: string[] = [];
  let failPath: string | null = null;
  const sources = {
    async fetchManifest() { return manifest; },
    async fetchStock() {
      await onStock?.();
      return { warehouseId: "fixture", pulledAt: "2026-01-01T00:00:00Z", items: [] };
    },
  };
  const prior = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname.slice(1);
    requests.push(path);
    if (path === failPath) return new Response(null, { status: 503 });
    const value = files[path as keyof typeof files];
    assert.ok(value);
    return new Response(value.slice());
  };
  return { storage, sources, requests, select: async (build: string) => { manifest = await makeManifest(build); },
    fail: (path: string | null) => { failPath = path; },
    onStock: (cb?: () => Promise<void>) => { onStock = cb; },
    cleanup: () => { globalThis.fetch = prior; } };
}

test("same-size active corruption is rejected on restart", async () => {
  const f = await fixture();
  try {
    const c = new OfflineCatalog(f.storage, f.sources);
    await c.download();
    await f.storage.sub("build-first").write("pack-0000.bin", different);
    const reopened = new OfflineCatalog(f.storage, f.sources);
    await reopened.init();
    assert.equal(reopened.ready, false);
    assert.equal(reopened.status().activeRelease, null);
  } finally { f.cleanup(); }
});

test("same-size previous corruption blocks rollback", async () => {
  const f = await fixture();
  try {
    const c = new OfflineCatalog(f.storage, f.sources);
    await c.download();
    await f.select("second");
    await c.download();
    await f.storage.sub("build-first").write("pack-0000.bin", different);
    await assert.rejects(c.rollback(), /damaged/);
    assert.equal(c.status().activeRelease, "second");
  } finally { f.cleanup(); }
});

test("corrupt completed staging file is downloaded again", async () => {
  const f = await fixture();
  try {
    const c = new OfflineCatalog(f.storage, f.sources);
    f.fail("pack-0001.bin");
    await assert.rejects(c.download(), /Download failed/);
    await f.storage.sub("build-first").write("pack-0000.bin", different);
    f.fail(null);
    f.requests.length = 0;
    await c.download();
    assert.equal(c.ready, true);
    assert.deepEqual(f.requests, ["pack-0000.bin", "pack-0001.bin"]);
    assert.deepEqual(await f.storage.sub("build-first").read("pack-0000.bin"), bytes);
  } finally { f.cleanup(); }
});

test("corrupted active data is refetched instead of copied into a new build", async () => {
  const f = await fixture();
  try {
    const c = new OfflineCatalog(f.storage, f.sources);
    await c.download();
    await f.storage.sub("build-first").write("pack-0000.bin", different);
    await f.select("second");
    f.requests.length = 0;
    await c.download();
    assert.deepEqual(f.requests, ["pack-0000.bin"]);
    assert.deepEqual(await f.storage.sub("build-second").read("pack-0000.bin"), bytes);
  } finally { f.cleanup(); }
});

test("activation detects late same-size corruption and retains old active build", async () => {
  const f = await fixture();
  try {
    const c = new OfflineCatalog(f.storage, f.sources);
    await c.download();
    await f.select("second");
    f.onStock(async () => { await f.storage.sub("build-second").write("pack-0000.bin", different); });
    await assert.rejects(c.download(), /missing/);
    assert.equal(c.status().activeRelease, "first");
    f.onStock();
    await c.download();
    assert.equal(c.status().activeRelease, "second");
    assert.deepEqual(await f.storage.sub("build-second").read("pack-0000.bin"), bytes);
  } finally { f.cleanup(); }
});
