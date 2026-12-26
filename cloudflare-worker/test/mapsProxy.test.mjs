import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../worker.js";
import { convertGoogleOpeningHours } from "../routes/mapsProxyRoutes.js";

function createMockKv() {
  const store = new Map();
  return {
    get: async (k) => (store.has(k) ? store.get(k) : null),
    put: async (k, v) => { store.set(k, String(v)); },
    delete: async (k) => { store.delete(k); },
  };
}

describe("Cloudflare Worker Google Maps Pay-as-you-go Proxy", () => {
  const MASTER = "test-master-secret-token";
  let originalFetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const makeReq = (path, env, { method = "POST", token = MASTER, body = null } = {}) =>
    worker.fetch(
      new Request(`https://trip-api.imcloud.dev${path}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== null ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      }),
      env,
      { waitUntil: () => {} }
    );

  it("rejects unauthenticated requests with 401 and exposes googleMapsProxyConfigured on /health", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const envNoKey = { API_SECRET_TOKEN: MASTER, SHARED_TRIPS: createMockKv() };
    const envWithKey = { ...envNoKey, GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key" };

    const unauth = await makeReq("/api/v1/maps/places/search", envWithKey, {
      token: "",
      body: { query: "東京鐵塔" },
    });
    expect(unauth.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();

    const h1 = await (await makeReq("/api/v1/health", envNoKey, { method: "GET", token: "" })).json();
    expect(h1.googleMapsProxyConfigured).toBe(false);
    const h2 = await (await makeReq("/api/v1/health", envWithKey, { method: "GET", token: "" })).json();
    expect(h2.googleMapsProxyConfigured).toBe(true);
  });

  it("enforces Fail-Closed 503 when neither D1 nor KV is available for quota accounting", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const envNoStorage = {
      API_SECRET_TOKEN: MASTER,
      GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key",
    };

    const res = await makeReq("/api/v1/maps/places/search", envNoStorage, {
      body: { query: "淺草寺" },
    });
    expect(res.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("proxies Places Pro search with strict Pro FieldMask and enforces daily/monthly hard caps", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          places: [
            {
              id: "ChIJ8T1GpMGOGGARlY_12345678",
              displayName: { text: "淺草寺" },
              formattedAddress: "日本東京都台東區淺草 2-3-1",
              location: { latitude: 35.7148, longitude: 139.7967 },
              googleMapsUri: "https://maps.google.com/?cid=123",
              primaryTypeDisplayName: { text: "佛教寺廟" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy;

    const env = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: createMockKv(),
      GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key",
      GOOGLE_MAPS_PRO_DAILY_CAP: "1",
      GOOGLE_MAPS_PRO_MONTHLY_CAP: "10",
    };

    const res1 = await makeReq("/api/v1/maps/places/search", env, {
      body: { query: "淺草寺", lat: 35.71, lng: 139.79, languageCode: "zh-TW" },
    });
    expect(res1.status).toBe(200);
    const data1 = await res1.json();
    expect(data1.places).toHaveLength(1);
    expect(data1.places[0]).toMatchObject({
      googlePlaceId: "ChIJ8T1GpMGOGGARlY_12345678",
      name: "淺草寺",
      source: "google",
    });

    // Verify Pro FieldMask excludes Enterprise/Atmosphere fields (rating/reviews/photos)
    const calledHeaders = fetchSpy.mock.calls[0][1].headers;
    expect(calledHeaders["X-Goog-FieldMask"]).toContain("places.displayName");
    expect(calledHeaders["X-Goog-FieldMask"]).not.toContain("rating");
    expect(calledHeaders["X-Goog-FieldMask"]).not.toContain("reviews");
    expect(calledHeaders["X-Goog-FieldMask"]).not.toContain("photos");

    // Second call hits daily cap = 1 -> 429 without calling upstream
    const res2 = await makeReq("/api/v1/maps/places/search", env, {
      body: { query: "晴空塔" },
    });
    expect(res2.status).toBe(429);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // /api/v1/maps/quota reflects 1 used in places_pro
    const quotaRes = await (await makeReq("/api/v1/maps/quota", env, { method: "GET" })).json();
    expect(quotaRes.configured).toBe(true);
    expect(quotaRes.buckets.places_pro.dayUsed).toBe(1);
    expect(quotaRes.buckets.places_pro.monthUsed).toBe(1);
  });

  it("enriches single place with Google opening hours & rating and enforces Enterprise cap", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: "ChIJ_test_ramen_001",
          displayName: { text: "一蘭拉麵 新宿中央東口店" },
          formattedAddress: "日本東京都新宿區新宿 3-34-11",
          rating: 4.5,
          userRatingCount: 4321,
          googleMapsUri: "https://maps.google.com/?cid=999",
          regularOpeningHours: {
            weekdayDescriptions: ["星期一: 11:00 – 22:00", "星期二: 公休"],
            periods: [
              { open: { day: 0, hour: 11, minute: 0 }, close: { day: 0, hour: 22, minute: 0 } },
              { open: { day: 1, hour: 11, minute: 0 }, close: { day: 1, hour: 22, minute: 0 } },
              { open: { day: 3, hour: 11, minute: 0 }, close: { day: 3, hour: 22, minute: 0 } },
              { open: { day: 4, hour: 11, minute: 0 }, close: { day: 4, hour: 22, minute: 0 } },
              { open: { day: 5, hour: 11, minute: 0 }, close: { day: 5, hour: 22, minute: 0 } },
              { open: { day: 6, hour: 11, minute: 0 }, close: { day: 6, hour: 22, minute: 0 } },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy;

    const env = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: createMockKv(),
      GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key",
      GOOGLE_MAPS_ENT_MONTHLY_CAP: "1",
    };

    const res = await makeReq("/api/v1/maps/places/enrich", env, {
      body: { googlePlaceId: "ChIJ_test_ramen_001", languageCode: "zh-TW" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.found).toBe(true);
    expect(data.enriched.googleRating).toBe(4.5);
    expect(data.enriched.googleRatingCount).toBe(4321);
    expect(data.enriched.openingHours.closedDays).toEqual([2]);
    expect(data.enriched.openingHours.open).toBe("11:00");
    expect(data.enriched.openingHours.close).toBe("22:00");

    // Monthly cap = 1 reached -> next call rejected with 429
    const blocked = await makeReq("/api/v1/maps/places/enrich", env, {
      body: { name: "築地市場" },
    });
    expect(blocked.status).toBe(429);
  });

  it("queries Google Routes Transit, safely omits past departureTime, and formats JPY fare", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          routes: [
            {
              duration: "1500s",
              distanceMeters: 8400,
              travelAdvisory: { transitFare: { currencyCode: "JPY", units: "240", nanos: 0 } },
              legs: [
                {
                  steps: [
                    { travelMode: "WALK", staticDuration: "240s" },
                    {
                      travelMode: "TRANSIT",
                      staticDuration: "1080s",
                      transitDetails: {
                        headsign: "澀谷・品川方面",
                        stopCount: 5,
                        stopDetails: {
                          departureStop: { name: "新宿駅" },
                          arrivalStop: { name: "東京駅" },
                        },
                        transitLine: {
                          nameShort: "JR 中央線快速",
                          color: "#F15A22",
                          vehicle: { type: "HEAVY_RAIL" },
                        },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy;

    const env = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: createMockKv(),
      GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key",
    };

    const res = await makeReq("/api/v1/maps/routes/transit", env, {
      body: {
        origin: { lat: 35.6896, lng: 139.7006 },
        destination: { lat: 35.6812, lng: 139.7671 },
        departureTime: "2020-01-01T09:00:00Z", // past time must be omitted!
        languageCode: "zh-TW",
      },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.itineraries[0].fareText).toBe("¥240");
    expect(data.itineraries[0].durationMin).toBe(25);
    expect(data.itineraries[0].legs.some((l) => l.routeShortName === "JR 中央線快速" && l.departureStop === "新宿駅")).toBe(true);

    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(sentBody.departureTime).toBeUndefined();
  });

  it("converts Google 24h regularOpeningHours cleanly", () => {
    const oh24 = convertGoogleOpeningHours({
      periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
      weekdayDescriptions: ["24 小時營業"],
    });
    expect(oh24).toMatchObject({ is24h: true, closedDays: [], source: "google" });
  });

  it("routes transit accepts address waypoints, rejects empty/null/zero endpoints, and sorts fastest-first", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          routes: [
            { duration: "5400s", distanceMeters: 42000, legs: [{ steps: [] }] },
            { duration: "2100s", distanceMeters: 31000, legs: [{ steps: [] }] },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy;

    const env = {
      API_SECRET_TOKEN: MASTER,
      SHARED_TRIPS: createMockKv(),
      GOOGLE_MAPS_SERVER_KEY: "AIza-fake-server-key",
    };

    const badRes = await makeReq("/api/v1/maps/routes/transit", env, {
      body: {
        origin: { lat: null, lng: null },
        destination: { lat: 0, lng: 0 },
      },
    });
    expect(badRes.status).toBe(400);

    const addrRes = await makeReq("/api/v1/maps/routes/transit", env, {
      body: {
        origin: { address: "橫濱中華街" },
        destination: { address: "熱海駅" },
        languageCode: "zh-TW",
      },
    });
    expect(addrRes.status).toBe(200);
    const addrData = await addrRes.json();
    expect(addrData.ok).toBe(true);
    expect(addrData.itineraries.map((i) => i.durationMin)).toEqual([35, 90]);
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(sentBody.origin).toEqual({ address: "橫濱中華街" });
    expect(sentBody.destination).toEqual({ address: "熱海駅" });
  });
});
