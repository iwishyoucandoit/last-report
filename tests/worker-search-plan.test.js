import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchPlan } from "../cloudflare-worker/src/search-plan.js";
import { validateSearchRequest } from "../js/search-engine.js";

const broadRoundTrip = {
  tripType: "roundTrip",
  originAirportCodes: ["TPE"],
  destinationAirportCodes: ["NRT", "HND"],
  outboundStart: "2027-03-16",
  outboundEnd: "2027-03-18",
  returnStart: "2027-03-24",
  returnEnd: "2027-03-26",
};

test("free Worker plan caps broad round-trip scraper work at eight distinct legs and reports truncation", () => {
  const plan = buildSearchPlan(broadRoundTrip);
  assert.equal(plan.queryCount, 8);
  assert.deepEqual(plan.outboundDates, ["2027-03-16", "2027-03-17"]);
  assert.deepEqual(plan.returnDates, ["2027-03-24", "2027-03-25"]);
  assert.equal(plan.airportPairs.length, 2);
  assert.equal(plan.warnings.length, 1);
  assert.ok(plan.combos.length > 0);
});

test("one-way plan has no return legs or combinations", () => {
  const plan = buildSearchPlan({
    ...broadRoundTrip,
    tripType: "oneWay",
    outboundEnd: "2027-03-17",
  });
  assert.deepEqual(plan.returnDates, []);
  assert.equal(plan.queryCount, 4);
  assert.ok(plan.combos.every((combo) => combo.returnDate === null));
});

test("adult cannot search with more lap infants than adults", () => {
  const result = validateSearchRequest({
    tripType: "roundTrip",
    originAirportCodes: ["TPE"],
    destinationAirportCodes: ["NRT"],
    outboundStart: "2027-03-16",
    outboundEnd: "2027-03-16",
    returnStart: "2027-03-24",
    returnEnd: "2027-03-24",
    adults: 1,
    children: 0,
    childAges: [],
    infants: 2,
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("嬰兒人數不可大於成人數。"));
});

