const airlineCatalog = require("./airline-catalog.json");
const recipeCatalog = require("./airline-search-recipes.json");
const airportCatalog = require("./airport-catalog.json");
const recipesByIcao = new Map(recipeCatalog.airlines.map((recipe) => [recipe.icaoCode, recipe]));
const countryByAirport = new Map(airportCatalog.airports.map((airport) => [airport.code, airport.countryCode]));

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
