import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchOsrmRoute, parseOsrmRouteJson } from "./osrm.ts";
import { preferRoutingProvider } from "./types.ts";

describe("preferRoutingProvider", () => {
  it("prefers OSRM over Google", () => {
    assert.equal(
      preferRoutingProvider({
        osrmUrl: "http://127.0.0.1:5000",
        googleMapsKey: "k",
      }),
      "osrm",
    );
    assert.equal(
      preferRoutingProvider({ googleMapsKey: "k" }),
      "google_deprecated",
    );
    assert.equal(preferRoutingProvider({}), "haversine");
  });
});

describe("parseOsrmRouteJson", () => {
  it("parses geojson geometry", () => {
    const json = JSON.stringify({
      code: "Ok",
      routes: [
        {
          distance: 1500.4,
          duration: 320.2,
          geometry: {
            coordinates: [
              [31.05, -17.82],
              [31.06, -17.83],
            ],
          },
        },
      ],
    });
    const r = parseOsrmRouteJson(json);
    assert.equal(r.etaSource, "osrm");
    assert.equal(r.distanceMeters, 1500);
    assert.equal(r.points.length, 2);
    assert.equal(r.points[0].lng, 31.05);
  });
});

const geometry = { type: "LineString", coordinates: [[31.05, -17.83], [31.06, -17.84]] };
const route = { distance: 1000.4, duration: 120.8, geometry };
const body = (value: unknown) => JSON.stringify({ code: "Ok", routes: [value] });

describe("strict OSRM acceptance", () => {
  it("rejects missing, negative, nonnumeric and oversized metrics", () => {
    for (const distance of [undefined, -1, "10", null, 2147483648]) {
      assert.throws(() => parseOsrmRouteJson(body({ ...route, distance })));
    }
    assert.throws(() => parseOsrmRouteJson(body({ ...route, duration: undefined })));
  });
  it("does not infer metrics from nested legs or later alternatives", () => {
    assert.throws(() => parseOsrmRouteJson(JSON.stringify({
      code: "Ok", routes: [{geometry, legs: [{distance: 100, duration: 20}]}, route],
    })));
  });
  it("rejects missing, malformed, short and out-of-range geometry", () => {
    for (const coordinates of [undefined, [], [[31, -17]], [[31,-17],[181,0]], [[31,-17],["31",-17]], [[31,-17],[31,-91]]]) {
      assert.throws(() => parseOsrmRouteJson(body({ ...route, geometry: {coordinates} })));
    }
    assert.throws(() => parseOsrmRouteJson(body({...route, geometry: {...geometry, type: "Point"}})));
  });
  it("accepts genuine zero metrics and rounds consistent values", () => {
    assert.equal(parseOsrmRouteJson(body({...route,distance:0,duration:0})).durationSeconds,0);
    assert.equal(parseOsrmRouteJson(body(route)).durationSeconds,121);
  });
  it("rejects provider errors and malformed documents", () => {
    for (const raw of ["{", "null", '{"code":"NoRoute"}', '{"code":"Ok","routes":[]}']) {
      assert.throws(() => parseOsrmRouteJson(raw));
    }
  });
  it("requests explicit bounded routing with no redirects", async () => {
    const result = await fetchOsrmRoute({baseUrl:"https://route.example.test"},{origin:{lat:-17.83,lng:31.05},destination:{lat:-17.84,lng:31.06}},async (input,init) => {
      assert.equal(String(input),"https://route.example.test/route/v1/driving/31.05,-17.83;31.06,-17.84?overview=full&geometries=geojson");
      assert.equal(init?.redirect,"error");
      assert.ok(init?.signal);
      return new Response(body(route));
    });
    assert.equal(result.etaSource,"osrm");
  });
  it("rejects invalid input before network access", async () => {
    let called = false;
    const mock: typeof fetch = async () => { called = true; return new Response(body(route)); };
    const req = {origin:{lat:-17.83,lng:31.05},destination:{lat:-17.84,lng:31.06}};
    for (const baseUrl of ["file:///tmp/route","https://a:b@route.example.test","https://route.example.test?x=1"]) {
      await assert.rejects(fetchOsrmRoute({baseUrl},req,mock));
    }
    await assert.rejects(fetchOsrmRoute({baseUrl:"https://route.example.test"},{...req,origin:{lat:91,lng:0}},mock));
    assert.equal(called,false);
  });
});
