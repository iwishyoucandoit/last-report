import test from "node:test";
import assert from "node:assert/strict";
import { filterMockFlights, searchMockFlights, validateSearchRequest } from "../js/search-engine.js";
import { LocalSearchRepository, MockAuthService } from "../js/mock-services.js";

function request(overrides = {}) {
  return {
    tripType: "oneWay",
    originAirportCodes: ["TPE"],
    destinationAirportCodes: ["NRT"],
    outboundStart: "2027-01-10",
    outboundEnd: "2027-01-10",
    returnStart: "",
    returnEnd: "",
    adults: 1,
    children: 0,
    infants: 0,
    childAges: [],
    includeConnections: false,
    cabin: "economy",
    ...overrides,
  };
}

test("accepts one-to-three inclusive dates and rejects longer ranges", () => {
  assert.equal(validateSearchRequest(request({ outboundEnd: "2027-01-12" })).valid, true);
  const result = validateSearchRequest(request({ outboundEnd: "2027-01-13" }));
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /最多 3 個日曆日/);
});

test("validates traveler counts and each child's age", () => {
  assert.equal(validateSearchRequest(request({ children: 2, childAges: [4, 11], adults: 1 })).valid, true);
  assert.equal(validateSearchRequest(request({ children: 2, childAges: [1, 12] })).valid, false);
  assert.equal(validateSearchRequest(request({ adults: 0 })).valid, false);
  assert.equal(validateSearchRequest(request({ adults: 1, infants: 2 })).valid, false);
  assert.equal(validateSearchRequest(request({ adults: 1, children: 9, childAges: Array(9).fill(8) })).valid, false);
});

test("expands return-date combinations and excludes same-day or earlier returns", () => {
  const result = searchMockFlights(request({
    tripType: "roundTrip",
    outboundEnd: "2027-01-12",
    returnStart: "2027-01-11",
    returnEnd: "2027-01-13",
  }));
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 12);
  assert.ok(result.results.every((plan) => plan.returnDate > plan.outboundDate));
});

test("shows direct flights by default and mixed-airline one-stop examples when enabled", () => {
  const directOnly = searchMockFlights(request());
  assert.ok(directOnly.results.length > 0);
  assert.ok(directOnly.results.every((plan) => plan.stops === 0));

  const withConnections = searchMockFlights(request({ includeConnections: true }));
  const transfer = withConnections.results.find((plan) => plan.stops === 1);
  assert.ok(transfer);
  assert.equal(transfer.outbound.segments.length, 2);
  assert.ok(transfer.outbound.carriers.length > 1);
});

test("calculates full-trip passenger fares and converts foreign currency to TWD", () => {
  const result = searchMockFlights(request({
    tripType: "roundTrip",
    returnStart: "2027-01-20",
    returnEnd: "2027-01-20",
    children: 1,
    childAges: [5],
    infants: 1,
    includeConnections: true,
  }));
  const twd = result.results.find((plan) => plan.id.startsWith("tpe-nrt-fa"));
  assert.equal(twd.originalTotal, 15800 + 8690 + 1580);
  assert.equal(twd.totalTWD, twd.originalTotal);

  const jpy = result.results.find((plan) => plan.id.startsWith("tpe-nrt-fb"));
  assert.equal(jpy.totalTWD, Math.round(jpy.originalTotal * 0.22));
});

test("keeps a fare with no exchange rate visible but out of TWD comparisons", () => {
  const result = searchMockFlights(request({
    destinationAirportCodes: ["KIX"],
    includeConnections: true,
  }));
  const missingRate = result.results.find((plan) => plan.currency === "HKD");
  assert.ok(missingRate);
  assert.equal(missingRate.totalTWD, null);
  assert.ok(filterMockFlights([missingRate], { maxPriceTWD: 50000 }).length === 0);
  assert.equal(filterMockFlights([missingRate], {}).length, 1);
});

test("applies airline, local-time, duration, and maximum TWD filters", () => {
  const plans = searchMockFlights(request({ includeConnections: true })).results;
  const filtered = filterMockFlights(plans, {
    airlineIds: ["alpha"],
    outDepartFrom: "07:00",
    outDepartTo: "10:00",
    outArriveFrom: "",
    outArriveTo: "",
    outDurationMin: "0",
    outDurationMax: "6",
    maxPriceTWD: "30000",
  });
  assert.ok(filtered.length > 0);
  assert.ok(filtered.every((plan) => plan.carriers.includes("alpha")));
  assert.ok(filtered.every((plan) => plan.totalTWD <= 30000));
});

test("simulated Google sign-in and saved searches stay scoped to each account", async () => {
  class MemoryStorage {
    values = new Map();
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, String(value)); }
    removeItem(key) { this.values.delete(key); }
  }
  const storage = new MemoryStorage();
  const auth = new MockAuthService(storage);
  assert.equal(auth.currentUser, null);
  const user = await auth.signInWithDemoAccount();
  assert.equal(user.uid, "demo-user");

  const repository = new LocalSearchRepository(storage);
  const saved = await repository.saveSearch(user.uid, {
    label: "台北 → 東京",
    searchCriteria: { tripType: "oneWay", adults: 1 },
    filters: {},
  });
  assert.equal((await repository.listSavedSearches(user.uid)).length, 1);
  assert.equal((await repository.listSavedSearches("another-user")).length, 0);
  await repository.deleteSavedSearch(user.uid, saved.id);
  assert.equal((await repository.listSavedSearches(user.uid)).length, 0);
  await auth.signOut();
  assert.equal(auth.currentUser, null);
});
