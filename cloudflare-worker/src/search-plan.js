const MAX_DATES_PER_DIRECTION = 2;
const MAX_AIRPORT_PAIRS = 2;

function listDates(start, end) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}$/.test(end || "")) return [];
  const dates = [];
  for (let time = Date.parse(`${start}T00:00:00Z`), last = Date.parse(`${end}T00:00:00Z`);
    Number.isFinite(time) && time <= last && dates.length < 32; time += 86_400_000) {
    dates.push(new Date(time).toISOString().slice(0, 10));
  }
  return dates;
}

/** Keep each free Worker invocation within a small, predictable scraper-query budget. */
export function buildSearchPlan(request) {
  const allOutboundDates = listDates(request.outboundStart, request.outboundEnd);
  const allReturnDates = request.tripType === "roundTrip" ? listDates(request.returnStart, request.returnEnd) : [];
  const allPairs = request.originAirportCodes.flatMap((from) => request.destinationAirportCodes.map((to) => ({ from, to })));
  const outboundDates = allOutboundDates.slice(0, MAX_DATES_PER_DIRECTION);
  const returnDates = allReturnDates.slice(0, MAX_DATES_PER_DIRECTION);
  const airportPairs = allPairs.slice(0, MAX_AIRPORT_PAIRS);
  const warnings = [];
  if (allOutboundDates.length > outboundDates.length || allReturnDates.length > returnDates.length) {
    warnings.push("為控制免費即時查詢量，本次每段日期最多查前兩天；請縮小日期區間以查完整日期。");
  }
  if (allPairs.length > airportPairs.length) {
    warnings.push("為控制免費即時查詢量，本次最多查前兩組機場；請縮小機場選擇以查完整組合。");
  }

  const combos = [];
  for (const outboundDate of outboundDates) {
    for (const returnDate of request.tripType === "roundTrip" ? returnDates : [null]) {
      if (!returnDate || returnDate > outboundDate) combos.push({ outboundDate, returnDate });
    }
  }
  const legs = new Set();
  for (const { from, to } of airportPairs) {
    for (const date of outboundDates) legs.add(`${from}|${to}|${date}`);
    for (const date of returnDates) legs.add(`${to}|${from}|${date}`);
  }
  return { airportPairs, outboundDates, returnDates, combos, queryCount: legs.size, warnings };
}
