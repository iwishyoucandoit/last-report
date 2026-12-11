const { onRequest } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { randomUUID } = require("node:crypto");
const { getAirlineCandidates, getProviderIds, searchOfficialAirlines } = require("./providers");
const { buildSearchPlan } = require("./search-plan");
const airportCatalog = require("./airport-catalog.json");

initializeApp();
const firestore = getFirestore();
firestore.settings({ ignoreUndefinedProperties: true });

const airportsByCode = Object.fromEntries(airportCatalog.airports.map((airport) => [airport.code, airport]));
const allowedAirports = new Set(Object.keys(airportsByCode));
const dayMs = 86_400_000;

function cityKey(code) {
  if (code === "TPE" || code === "TSA") return "taipei";
  if (code === "NRT" || code === "HND") return "tokyo";
  const airport = airportsByCode[code];
  return [airport?.countryCode, airport?.region, airport?.municipality].join(":").toLocaleLowerCase();
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validRange(start, end) {
  if (!validDate(start) || !validDate(end) || end < start) return false;
  return (Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / dayMs < 3;
}

function validateRequest(body = {}) {
  const errors = [];
  if (typeof body.sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.sessionId)) errors.push("搜尋工作階段識別碼無效。");
  if (body.tripType !== "oneWay" && body.tripType !== "roundTrip") errors.push("行程類型無效。");
  for (const field of ["originAirportCodes", "destinationAirportCodes"]) {
    if (!Array.isArray(body[field]) || !body[field].length) errors.push("出發及目的機場不可空白。");
    else if (body[field].some((code) => !allowedAirports.has(code))) errors.push("含有不在全球機場目錄內的代碼。");
  }
  const origins = body.originAirportCodes ?? [];
  const destinations = body.destinationAirportCodes ?? [];
  if (origins.some((code) => destinations.some((to) => cityKey(code) === cityKey(to)))) {
    errors.push("出發城市與目的城市不可相同。");
  }
  if (!validRange(body.outboundStart, body.outboundEnd)) errors.push("去程日期須有效，且區間不得超過 3 天。");
  if (body.tripType === "roundTrip") {
    if (!validRange(body.returnStart, body.returnEnd)) errors.push("回程日期須有效，且區間不得超過 3 天。");
    if (validDate(body.outboundStart) && validDate(body.returnStart) && body.returnStart <= body.outboundStart) {
      errors.push("回程開始日期須晚於去程開始日期。");
    }
    if (validRange(body.outboundStart, body.outboundEnd) && validRange(body.returnStart, body.returnEnd)) {
      const outboundDates = dateList(body.outboundStart, body.outboundEnd);
      const returnDates = dateList(body.returnStart, body.returnEnd);
      if (!outboundDates.some((outboundDate) => returnDates.some((returnDate) => returnDate > outboundDate))) {
        errors.push("回程日期範圍必須含有晚於去程的日期。");
      }
    }
  }

  const adults = Number(body.adults);
  const children = Number(body.children);
  const infants = Number(body.infants);
  const ages = body.childAges;
  if (!Number.isInteger(adults) || adults < 1) errors.push("成人至少 1 人。");
  if (!Number.isInteger(children) || children < 0 || children > 8 || !Array.isArray(ages) || ages.length !== children) {
    errors.push("兒童人數或年齡資料無效。");
  } else if (ages.some((age) => !Number.isInteger(Number(age)) || Number(age) < 2 || Number(age) > 11)) {
    errors.push("兒童年齡須為 2 至 11 歲。");
  }
  if (!Number.isInteger(infants) || infants < 0 || infants > adults) errors.push("嬰兒人數不可大於成人數。");
  if (adults + children + infants > 9) errors.push("旅客總數最多 9 人。");
  if (body.cabin !== "economy") errors.push("首版僅支援經濟艙。");
  return errors;
}

function dateList(start, end) {
  const dates = [];
  for (let timestamp = Date.parse(start + "T00:00:00Z"); timestamp <= Date.parse(end + "T00:00:00Z"); timestamp += dayMs) {
    dates.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return dates;
}

async function deletePreviousSessionData(sessionId) {
  for (const collectionName of ["flightSearchResults", "flightSearchRuns"]) {
    const snapshot = await firestore.collection(collectionName).where("sessionId", "==", sessionId).get();
    for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
      const batch = firestore.batch();
      snapshot.docs.slice(offset, offset + 450).forEach((document) => batch.delete(document.ref));
      await batch.commit();
    }
  }
}

async function saveSearchResults({ sessionId, runId, results, warnings, expiresAt }) {
  const runRef = firestore.collection("flightSearchRuns").doc(runId);
  for (let offset = 0; offset < results.length; offset += 450) {
    const batch = firestore.batch();
    results.slice(offset, offset + 450).forEach((result) => {
      const resultRef = firestore.collection("flightSearchResults").doc();
      batch.set(resultRef, { ...result, sessionId, searchRunId: runId, expiresAt });
    });
    await batch.commit();
  }
  await runRef.update({
    status: "complete",
    completedAt: new Date(),
    resultCount: results.length,
    warnings,
  });
}

exports.searchFlights = onRequest({
  region: "asia-east1",
  timeoutSeconds: 540,
  memory: "512MiB",
  maxInstances: 3,
  cors: [
    /^https:\/\/iwishyoucandoit\.github\.io$/,
    /^http:\/\/localhost:\d+$/,
    /^http:\/\/127\.0\.0\.1:\d+$/,
  ],
}, async (req, res) => {
  res.set("Cache-Control", "no-store, max-age=0");
  res.set("Pragma", "no-cache");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "只接受 POST 請求。" });

  const errors = validateRequest(req.body);
  if (errors.length) return res.status(400).json({ ok: false, errors });

  const sessionId = req.body.sessionId;
  const combinations = buildSearchPlan(req.body);
  const candidateAirlines = getAirlineCandidates(req.body);
  const candidateSummary = candidateAirlines.map((airline) => ({
    name: airline.name,
    iataCode: airline.iataCode,
    icaoCode: airline.icaoCode,
    website: airline.website,
    homeCountry: airline.homeCountry,
    serviceCountries: airline.serviceCountries,
    serviceCountriesStatus: airline.serviceCountriesStatus,
    officialWebsiteStatus: airline.officialWebsiteStatus,
    routeDataSnapshot: airline.routeDataSnapshot,
    searchRecipeStatus: airline.searchRecipeStatus,
    searchRecipeExecutable: airline.searchRecipeExecutable,
    searchBookingEntryUrl: airline.searchBookingEntryUrl,
    routeMatch: {
      outboundAirportPairCount: airline.routeMatch?.outboundAirportPairs.length ?? 0,
      returnAirportPairCount: airline.routeMatch?.returnAirportPairs.length ?? 0,
      roundTripAirportPairCount: airline.routeMatch?.roundTripAirportPairs.length ?? 0,
      sampleOutboundAirportPairs: airline.routeMatch?.outboundAirportPairs.slice(0, 8) ?? [],
    },
  }));
  const runId = randomUUID();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  const runRef = firestore.collection("flightSearchRuns").doc(runId);
  try {
    await deletePreviousSessionData(sessionId);
    await runRef.set({
      sessionId,
      status: "fetching",
      createdAt: new Date(),
      expiresAt,
      request: req.body,
      combinations,
      candidateAirlines: candidateSummary,
      providers: getProviderIds(req.body),
    });
    const { results, warnings } = await searchOfficialAirlines(req.body, combinations);
    await saveSearchResults({ sessionId, runId, results, warnings, expiresAt });
    return res.status(200).json({
      ok: true,
      results,
      warnings,
      fetchedAt: new Date().toISOString(),
      searchRunId: runId,
      queryCount: combinations.length,
      queries: combinations,
    });
  } catch (error) {
    try {
      await runRef.set({ sessionId, status: "failed", createdAt: new Date(), expiresAt, error: error.message }, { merge: true });
    } catch {
      logger.error("Failed to store flight-search failure record", { runId });
    }
    logger.warn("Official airline search failed", { message: error.message, warnings: error.warnings ?? [] });
    return res.status(error.statusCode ?? 502).json({
      ok: false,
      error: error.message || "無法從航空公司官網取得資料。",
      warnings: error.warnings ?? [],
      candidateAirlines: candidateSummary,
      routeCatalogSnapshot: require("./airline-catalog.json").routeDataSnapshot,
    });
  }
});
