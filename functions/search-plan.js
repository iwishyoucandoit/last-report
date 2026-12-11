const DAY_MS = 86_400_000;

function expandRange(start, end) {
  const first = Date.parse(start + "T00:00:00.000Z");
  const last = Date.parse(end + "T00:00:00.000Z");
  const dates = [];
  for (let timestamp = first; timestamp <= last; timestamp += DAY_MS) {
    dates.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return dates;
}

function buildSearchPlan(request) {
  const outboundDates = expandRange(request.outboundStart, request.outboundEnd);
  const returnDates = request.tripType === "roundTrip"
    ? expandRange(request.returnStart, request.returnEnd)
    : [null];
  const combinations = [];
  for (const outboundDate of outboundDates) {
    for (const returnDate of returnDates) {
      if (returnDate && returnDate <= outboundDate) continue;
      combinations.push({ outboundDate, returnDate });
    }
  }
  return combinations;
}

module.exports = { buildSearchPlan };
