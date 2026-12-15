const airlineCatalog = require("./airline-catalog.json");
const recipeCatalog = require("./airline-search-recipes.json");
const airportCatalog = require("./airport-catalog.json");
const recipesByIcao = new Map(recipeCatalog.airlines.map((recipe) => [recipe.icaoCode, recipe]));
const countryByAirport = new Map(airportCatalog.airports.map((airport) => [airport.code, airport.countryCode]));
const airportByCode = new Map(airportCatalog.airports.map((airport) => [airport.code, airport]));
function normalizeLiveLeg(leg, fallbackDate) {
  if (!leg || !Array.isArray(leg.legs) || !leg.legs.length) return null;
  const segments = leg.legs.map((item) => {
    const from = item.departure, to = item.arrival;
    const depDate = item.departure_date || fallbackDate;
    const depTime = item.departure_time || "00:00";
    const arrDate = item.arrival_date || depDate;
    const arrTime = item.arrival_time || depTime;
    const fromAirport = airportByCode.get(from) || {};
    const toAirport = airportByCode.get(to) || {};
    const carrierId = (item.flight_number || "XX").replace(/\d.*/, "") || "XX";
    const departureUtc = new Date(`${depDate}T${depTime}:00Z`).toISOString();
    const durationMinutes = Number(item.duration_minutes) || 0;
    const arrivalUtc = new Date(Date.parse(departureUtc) + durationMinutes * 60000).toISOString();
    return { carrierId, carrierName: item.carrier || carrierId, flightNo: item.flight_number || "—", from, to,
      departureTime: depTime, departureTimeLocal: depTime, arrivalTimeLocal: arrTime,
      departureDate: depDate, arrivalDate: arrDate, departureUtc, arrivalUtc,
      durationMinutes, fromName: fromAirport.name || from, toName: toAirport.name || to };
  });
  const first = segments[0], last = segments.at(-1);
  return { segments, carriers: [...new Set(segments.map((s) => s.carrierId))],
    transferAirports: segments.slice(0, -1).map((s) => s.to), stops: segments.length - 1,
    departureUtc: first.departureUtc, arrivalUtc: last.arrivalUtc, departureDate: first.departureDate,
    departureTimeLocal: first.departureTimeLocal, arrivalDate: last.arrivalDate,
    arrivalTimeLocal: last.arrivalTimeLocal, durationMinutes: Number(leg.duration_minutes) || segments.reduce((n,s)=>n+s.durationMinutes,0) };
}
function normalizeLiveOffer(offer, request, index) {
  const outbound = normalizeLiveLeg(offer.outbound, request.outboundStart);
  const inbound = offer.return ? normalizeLiveLeg(offer.return, request.returnStart) : null;
  if (!outbound) return null;
  const currency = offer.currency || "TWD";
  const total = Number(offer.price);
  if (!Number.isFinite(total)) return null;
  const carriers = [...new Set([...outbound.carriers, ...(inbound?.carriers || [])])];
  const names = [...new Set([...(offer.outbound?.legs || []), ...(offer.return?.legs || [])].map(x=>x.carrier).filter(Boolean))];
  return { id: `live-${index}-${outbound.departureDate}-${inbound?.departureDate || "oneway"}`, tripType: inbound ? "roundTrip" : "oneWay",
    originAirport: outbound.segments[0].from, destinationAirport: outbound.segments.at(-1).to,
    outbound, inbound, outboundDate: outbound.departureDate, returnDate: inbound?.departureDate || "",
    carriers, carrierNames: names.length ? names : carriers, stops: outbound.stops, transferAirports: outbound.transferAirports,
    currency, originalTotal: total, totalTWD: currency === "TWD" ? Math.round(total) : null,
    exchangeRate: currency === "TWD" ? 1 : null, exchangeRateAsOf: null, taxIncluded: true,
    demoData: false, sourceName: "OctoTrip 即時票價", bookingUrl: offer.booking_url || null,
    updatedAt: new Date().toISOString(), passengerCount: Number(request.adults) + Number(request.children || 0) + Number(request.infants || 0),
    baggage: offer.baggage || null, gate: offer.gate || null };
}
const OCTOTRIP_MCP = "https://mcp.octotrip.app/flights/mcp";
async function mcpCall(id, method, params) {
  const response = await fetch(OCTOTRIP_MCP, { method: "POST", headers: {
    "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
  }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(60000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`即時票價來源回應 ${response.status}`);
  const dataLine = body.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n") || body;
  const packet = JSON.parse(dataLine);
  if (packet.error) throw new Error(packet.error.message || "外部票價服務發生錯誤");
  return packet.result;
}
async function searchExternalFlights(request, combinations) {
  const results = [];
  for (const combination of combinations) {
    for (const origin of request.originAirportCodes) for (const destination of request.destinationAirportCodes) {
      if (countryByAirport.get(origin) === countryByAirport.get(destination)) continue;
      await mcpCall(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "farewise", version: "1.0" } });
      const result = await mcpCall(2, "tools/call", { name: "search", arguments: {
        origin, destination, departure_date: combination.outboundDate,
        ...(combination.returnDate ? { return_date: combination.returnDate } : {}),
        adults: Number(request.adults), children: Number(request.children || 0), infants: Number(request.infants || 0),
        trip_class: "Y", currency: "TWD", locale: "zh-TW",
      } });
      const textContent = result?.content?.find((item) => item.type === "text")?.text;
      if (result?.isError) throw new Error(textContent || "外部票價服務查詢失敗");
      if (!textContent) continue;
      let payload;
      try { payload = JSON.parse(textContent); } catch { throw new Error("外部票價服務回傳格式無法解析"); }
      results.push(...(payload.results || []).map((offer) => normalizeLiveOffer(offer, request, results.length)).filter(Boolean));
    }
  }
  return results;
}
// Amadeus provides live flight offers through a supported API, avoiding fragile
// scraping of booking pages. Credentials are stored only in Cloud Functions env.
async function amadeusToken() {
  const key = process.env.AMADEUS_API_KEY;
  const secret = process.env.AMADEUS_API_SECRET;
  if (!key || !secret) throw new Error("尚未設定 AMADEUS_API_KEY / AMADEUS_API_SECRET。");
  const base = process.env.AMADEUS_HOST || "https://api.amadeus.com";
  const response = await fetch(`${base}/v1/security/oauth2/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: key, client_secret: secret }),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(data.error_description || "Amadeus 認證失敗。");
  return { token: data.access_token, base };
}
async function searchAmadeus(request) {
  const { token, base } = await amadeusToken();
  const origins = request.originAirportCodes.filter((code) => countryByAirport.get(code) === "TW" || countryByAirport.get(code) === "JP");
  const destinations = request.destinationAirportCodes.filter((code) => countryByAirport.get(code) === "TW" || countryByAirport.get(code) === "JP");
  const url = new URL(`${base}/v2/shopping/flight-offers`);
  const params = { adults: request.adults, children: request.children || undefined, infants: request.infants || undefined,
    travelClass: "ECONOMY", currencyCode: "TWD", max: 50, nonStop: request.includeConnections ? undefined : true };
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  const offers = [];
  for (const origin of origins) for (const destination of destinations) {
    const q = new URL(url); q.searchParams.set("originLocationCode", origin); q.searchParams.set("destinationLocationCode", destination);
    q.searchParams.set("departureDate", request.outboundDate);
    if (request.returnDate) q.searchParams.set("returnDate", request.returnDate);
    const response = await fetch(q, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(25000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.errors?.[0]?.detail || `Amadeus 查價失敗 (${response.status})`);
    // Flight-offer normalization follows below; preserve raw offer for clients
    // until the UI adapter converts segment timestamps and totals.
    offers.push(...(data.data || []).map((offer) => ({ provider: "amadeus", offer })));
  }
  return offers;
}

// Add a provider here only after confirming its official booking source and
// implementing a fresh, no-cache search adapter for that airline.
const adaptersByIcao = new Map();
const routeGraphs = new Map(airlineCatalog.airlines.map((airline) => {
  const graph = new Map();
  for (const route of airline.routePairs) {
    if (!graph.has(route.from)) graph.set(route.from, new Set());
    graph.get(route.from).add(route.to);
  }
  return [airline.icaoCode, graph];
}));

function hasRoute(airline, from, to) {
  return routeGraphs.get(airline.icaoCode)?.get(from)?.has(to) ?? false;
}

function hasAtMostOneStop(airline, from, to) {
  if (hasRoute(airline, from, to)) return true;
  const firstLegs = routeGraphs.get(airline.icaoCode)?.get(from) ?? [];
  for (const transfer of firstLegs) {
    if (transfer !== from && transfer !== to && hasRoute(airline, transfer, to)) return true;
  }
  return false;
}

function isSupportedMarket(request) {
  const origins = request.originAirportCodes ?? [];
  const destinations = request.destinationAirportCodes ?? [];
  if (!origins.length || !destinations.length) return false;
  const originCountries = origins.map((code) => countryByAirport.get(code));
  const destinationCountries = destinations.map((code) => countryByAirport.get(code));
  return (originCountries.every((code) => code === "TW") && destinationCountries.every((code) => code === "JP"))
    || (originCountries.every((code) => code === "JP") && destinationCountries.every((code) => code === "TW"));
}

function getAirlineCandidates(request) {
  if (!isSupportedMarket(request)) return [];
  const origins = request.originAirportCodes ?? [];
  const destinations = request.destinationAirportCodes ?? [];
  const reachable = (airline, from, to) => request.includeConnections
    ? hasAtMostOneStop(airline, from, to)
    : hasRoute(airline, from, to);

  return airlineCatalog.airlines.flatMap((airline) => {
    const outboundAirportPairs = origins.flatMap((origin) => destinations
      .filter((destination) => reachable(airline, origin, destination))
      .map((destination) => ({ from: origin, to: destination })));
    if (!outboundAirportPairs.length) return [];

    const roundTrip = request.tripType === "roundTrip";
    const returnAirportPairs = roundTrip
      ? destinations.flatMap((origin) => origins
        .filter((destination) => reachable(airline, origin, destination))
        .map((destination) => ({ from: origin, to: destination })))
      : [];
    if (roundTrip && !returnAirportPairs.length) return [];
    const roundTripAirportPairs = roundTrip
      ? outboundAirportPairs.flatMap((outbound) => returnAirportPairs.map((inbound) => ({ outbound, inbound })))
      : [];

    return [{
      ...airline,
      searchRecipeStatus: recipesByIcao.get(airline.icaoCode)?.status ?? "recipe-missing",
      searchRecipeExecutable: recipesByIcao.get(airline.icaoCode)?.executable === true,
      searchBookingEntryUrl: recipesByIcao.get(airline.icaoCode)?.bookingEntryUrl ?? null,
      routeMatch: {
        outboundAirportPairs,
        returnAirportPairs,
        roundTripAirportPairs,
        includesConnectionSearch: Boolean(request.includeConnections),
      },
    }];
  });
}

function getProviderIds(request) {
  return getAirlineCandidates(request)
    .filter((airline) => airline.searchRecipeExecutable && adaptersByIcao.has(airline.icaoCode))
    .map((airline) => airline.icaoCode);
}

async function searchOfficialAirlines(request, combinations) {
  if (isSupportedMarket(request)) {
    const live = await searchExternalFlights(request, combinations);
    if (live.length) return { results: live, warnings: [], candidates: [] };
    throw Object.assign(new Error("外部即時來源目前沒有回傳符合條件的台日航班。"), { statusCode: 502 });
  }
  const candidates = getAirlineCandidates(request);
  const matchingProviders = candidates
    .map((airline) => ({ airline, adapter: adaptersByIcao.get(airline.icaoCode) }))
    .filter((item) => item.adapter && item.airline.searchRecipeExecutable);
  const unconnected = candidates.filter((airline) => !airline.searchRecipeExecutable || !adaptersByIcao.has(airline.icaoCode));

  if (!matchingProviders.length) {
    const error = new Error(!isSupportedMarket(request)
      ? "目前查價範圍只開放台灣與日本之間的航線。"
      : candidates.length
      ? "已依航線清單篩出符合航空公司，但官網操作表尚未逐家核實並啟用，因此目前不會自動操作官網或回傳票價。"
      : "候選名錄未找到符合此航線的航空公司；航線快照可能未涵蓋最新航點。" );
    error.statusCode = 503;
    error.candidates = candidates;
    throw error;
  }

  const tasks = combinations.flatMap((combination) => matchingProviders.map((provider) => ({ ...provider, combination })));
  const results = [];
  const warnings = unconnected.map((airline) => airline.name + "：官網操作表尚未核實或查價連接器未啟用");
  let cursor = 0;
  const workerCount = Math.min(3, tasks.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      try {
        const offers = await task.adapter.search({ ...request, ...task.combination });
        if (!Array.isArray(offers)) throw new Error("官網連接器未回傳行程清單。");
        results.push(...offers);
      } catch (error) {
        const dateText = task.combination.returnDate
          ? task.combination.outboundDate + "／" + task.combination.returnDate
          : task.combination.outboundDate;
        warnings.push(task.airline.name + " " + dateText + "：" + (error?.message ?? String(error)));
      }
    }
  });
  await Promise.all(workers);
  if (!results.length && warnings.length) {
    const error = new Error("目前無法從已設定的航空公司官網取得票價。");
    error.statusCode = 502;
    error.warnings = warnings;
    error.candidates = candidates;
    throw error;
  }
  return { results, warnings, candidates };
}

module.exports = { getAirlineCandidates, getProviderIds, searchOfficialAirlines, isSupportedMarket };
