import { AIRPORTS, AIRLINES, EXCHANGE_RATES, TRIP_PLAN_TEMPLATES } from "./data.js";

const MAX_RANGE_DAYS = 3;
const MAX_TRAVELERS = 9;
const MINUTE = 60_000;
const DAY = 86_400_000;

function dateToUtcTime(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return NaN;
  const [year, month, day] = value.split("-").map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return NaN;
  return timestamp;
}

function todayIsoDate() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

export function expandDateRange(start, end) {
  if (!start || !end) return [];
  const startTime = dateToUtcTime(start);
  const endTime = dateToUtcTime(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) return [];
  const dates = [];
  for (let time = startTime; time <= endTime; time += DAY) {
    dates.push(new Date(time).toISOString().slice(0, 10));
    if (dates.length > MAX_RANGE_DAYS) return dates;
  }
  return dates;
}

function rangeIssue(start, end, label) {
  if (!start || !end) return label + "日期未填完整。";
  const startTime = dateToUtcTime(start);
  const endTime = dateToUtcTime(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return label + "日期格式無效。";
  if (endTime < startTime) return label + "結束日期不可早於開始日期。";
  if (start < todayIsoDate()) return label + "日期不可早於今天。";
  if ((endTime - startTime) / DAY >= MAX_RANGE_DAYS) return label + "日期區間最多 3 個日曆日（含起訖日）。";
  const dates = expandDateRange(start, end);
  if (!dates.length) return label + "日期區間無效。";
  return "";
}

export function validateSearchRequest(request) {
  const errors = [];
  if (request.tripType !== "oneWay" && request.tripType !== "roundTrip") errors.push("請選擇單程或來回行程。");
  const origins = request.originAirportCodes ?? [];
  const destinations = request.destinationAirportCodes ?? [];
  if (!origins.length) errors.push("請至少保留一個出發機場。");
  if (!destinations.length) errors.push("請至少保留一個目的機場。");
  const originCities = new Set(origins.map((code) => AIRPORTS[code]?.cityId).filter(Boolean));
  const destinationCities = new Set(destinations.map((code) => AIRPORTS[code]?.cityId).filter(Boolean));
  if ([...originCities].some((city) => destinationCities.has(city))) errors.push("出發城市與目的城市不可相同。");
  if (origins.some((code) => !AIRPORTS[code]) || destinations.some((code) => !AIRPORTS[code])) errors.push("找不到選取的機場資料，請重新選擇城市或機場。");

  const outboundIssue = rangeIssue(request.outboundStart, request.outboundEnd, "去程");
  if (outboundIssue) errors.push(outboundIssue);
  if (request.tripType === "roundTrip") {
    const returnIssue = rangeIssue(request.returnStart, request.returnEnd, "回程");
    if (returnIssue) errors.push(returnIssue);
    if (request.outboundStart && request.returnStart && request.returnStart <= request.outboundStart) {
      errors.push("回程開始日期須晚於去程開始日期。" );
    }
    if (!returnIssue && !outboundIssue) {
      const outDates = expandDateRange(request.outboundStart, request.outboundEnd);
      const returnDates = expandDateRange(request.returnStart, request.returnEnd);
      if (!outDates.some((outDate) => returnDates.some((returnDate) => returnDate > outDate))) {
        errors.push("回程日期範圍需包含晚於去程起飛日的日期。");
      }
    }
  }

  const adults = Number(request.adults);
  const children = Number(request.children ?? (request.childAges ?? []).length);
  const infants = Number(request.infants);
  const childAges = request.childAges ?? [];
  const total = adults + infants + children;
  if (!Number.isInteger(adults) || adults < 1) errors.push("成人至少需要 1 人。");
  if (!Number.isInteger(children) || children < 0 || children > 8) errors.push("兒童人數須為 0 至 8 人。");
  if (children !== childAges.length) errors.push("請為每位兒童填寫搭機年齡。");
  if (!Number.isInteger(infants) || infants < 0) errors.push("嬰兒人數必須是 0 或以上的整數。");
  if (infants > adults) errors.push("嬰兒人數不可大於成人數。");
  if (total > MAX_TRAVELERS) errors.push("旅客總人數最多 9 人。");
  if (childAges.some((age) => !Number.isInteger(Number(age)) || Number(age) < 2 || Number(age) > 11)) {
    errors.push("每位兒童搭機年齡須為 2 至 11 歲。");
  }
  return { valid: errors.length === 0, errors };
}

function localDateTimeToUtc(date, time, airportCode) {
  const airport = AIRPORTS[airportCode];
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  return localAsUtc - airport.utcOffsetMinutes * MINUTE;
}

function partsInZone(timestamp, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function makeLeg(segmentTemplates, date) {
  const segments = segmentTemplates.map((template) => {
    const departureMs = localDateTimeToUtc(date, template.departureTime, template.from);
    const arrivalMs = departureMs + template.durationMinutes * MINUTE;
    const fromAirport = AIRPORTS[template.from];
    const toAirport = AIRPORTS[template.to];
    const dep = partsInZone(departureMs, fromAirport.timezone);
    const arr = partsInZone(arrivalMs, toAirport.timezone);
    return {
      ...template,
      departureUtc: new Date(departureMs).toISOString(),
      arrivalUtc: new Date(arrivalMs).toISOString(),
      departureDate: dep.year + "-" + dep.month + "-" + dep.day,
      departureTimeLocal: dep.hour + ":" + dep.minute,
      arrivalDate: arr.year + "-" + arr.month + "-" + arr.day,
      arrivalTimeLocal: arr.hour + ":" + arr.minute,
      fromName: fromAirport.name,
      toName: toAirport.name,
      fromTimezone: fromAirport.timezone,
      toTimezone: toAirport.timezone,
    };
  });
  const first = segments[0];
  const last = segments.at(-1);
  const carriers = [...new Set(segments.map((segment) => segment.carrierId))];
  const transferAirports = segments.slice(0, -1).map((segment) => segment.to);
  return {
    segments,
    carriers,
    transferAirports,
    stops: segments.length - 1,
    departureUtc: first.departureUtc,
    arrivalUtc: last.arrivalUtc,
    departureDate: first.departureDate,
    departureTimeLocal: first.departureTimeLocal,
    arrivalDate: last.arrivalDate,
    arrivalTimeLocal: last.arrivalTimeLocal,
    durationMinutes: Math.round((Date.parse(last.arrivalUtc) - Date.parse(first.departureUtc)) / MINUTE),
  };
}

function fareForPassengers(unitFare, request) {
  const adults = Number(request.adults);
  const infants = Number(request.infants);
  const childAges = request.childAges ?? [];
  return unitFare.adult * adults
    + childAges.reduce((sum, age) => sum + (Number(age) < 6 ? unitFare.childUnder6 : unitFare.child6to11), 0)
    + unitFare.infant * infants;
}

function buildItinerary(template, request, outboundDate, returnDate, rates) {
  const outbound = makeLeg(template.outbound, outboundDate);
  const inbound = returnDate ? makeLeg(template.inbound, returnDate) : null;
  const passengers = Number(request.adults) + Number(request.infants) + (request.childAges ?? []).length;
  const fare = request.tripType === "roundTrip" ? template.returnFare : template.oneWayFare;
  const originalTotal = fareForPassengers(fare, request);
  const rate = rates[template.currency];
  const totalTWD = rate ? Math.round(originalTotal * rate.rateToTWD) : null;
  const carriers = [...new Set([...outbound.carriers, ...(inbound?.carriers ?? [])])];
  const outboundDateValue = outbound.departureDate;
  const returnDateValue = inbound?.departureDate ?? "";
  return {
    id: [template.id, outboundDateValue, returnDateValue, request.tripType].join("|"),
    tripType: request.tripType,
    originAirport: template.originAirport,
    destinationAirport: template.destinationAirport,
    outboundDate: outboundDateValue,
    returnDate: returnDateValue,
    outbound,
    inbound,
    carriers,
    carrierNames: carriers.map((id) => AIRLINES[id]?.name ?? id),
    stops: outbound.stops,
    transferAirports: outbound.transferAirports,
    currency: template.currency,
    originalTotal,
    totalTWD,
    exchangeRate: rate?.rateToTWD ?? null,
    exchangeRateAsOf: rate?.asOf ?? null,
    taxIncluded: template.taxIncluded,
    demoData: template.demoData,
    updatedAt: template.updatedAt,
    passengerCount: passengers,
  };
}

export function searchMockFlights(request, options = {}) {
  const validation = validateSearchRequest(request);
  if (!validation.valid) return { ok: false, errors: validation.errors, results: [] };
  const rates = options.exchangeRates ?? EXCHANGE_RATES;
  const templates = options.templates ?? TRIP_PLAN_TEMPLATES;
  const outboundDates = expandDateRange(request.outboundStart, request.outboundEnd);
  const returnDates = request.tripType === "roundTrip"
    ? expandDateRange(request.returnStart, request.returnEnd)
    : [""];
  const plans = [];
  for (const outboundDate of outboundDates) {
    for (const returnDate of returnDates) {
      if (returnDate && returnDate <= outboundDate) continue;
      for (const template of templates) {
        if (!request.originAirportCodes.includes(template.originAirport)) continue;
        if (!request.destinationAirportCodes.includes(template.destinationAirport)) continue;
        if (template.outbound.length > 1 && !request.includeConnections) continue;
        plans.push(buildItinerary(template, request, outboundDate, returnDate, rates));
      }
    }
  }
  plans.sort(comparePlans);
  return { ok: true, errors: [], results: plans };
}

function comparePlans(a, b) {
  const dateOrder = a.outboundDate.localeCompare(b.outboundDate);
  if (dateOrder) return dateOrder;
  const returnOrder = a.returnDate.localeCompare(b.returnDate);
  if (returnOrder) return returnOrder;
  if (a.totalTWD == null && b.totalTWD != null) return 1;
  if (b.totalTWD == null && a.totalTWD != null) return -1;
  const priceOrder = (a.totalTWD ?? Infinity) - (b.totalTWD ?? Infinity);
  if (priceOrder) return priceOrder;
  const timeOrder = a.outbound.departureTimeLocal.localeCompare(b.outbound.departureTimeLocal);
  return timeOrder || a.id.localeCompare(b.id);
}

function inTimeWindow(value, from, to) {
  if (!from && !to) return true;
  if (from && value < from) return false;
  if (to && value > to) return false;
  return true;
}

function inDurationWindow(minutes, minHours, maxHours) {
  if (minHours !== "" && Number.isFinite(Number(minHours)) && minutes < Number(minHours) * 60) return false;
  if (maxHours !== "" && Number.isFinite(Number(maxHours)) && minutes > Number(maxHours) * 60) return false;
  return true;
}

export function validateFlightFilters(filters = {}, tripType = "roundTrip") {
  const errors = [];
  const timeRanges = [
    ["outDepartFrom", "outDepartTo", "去程起飛"],
    ["outArriveFrom", "outArriveTo", "去程抵達"],
  ];
  if (tripType === "roundTrip") {
    timeRanges.push(
      ["returnDepartFrom", "returnDepartTo", "回程起飛"],
      ["returnArriveFrom", "returnArriveTo", "回程抵達"],
    );
  }
  for (const [fromKey, toKey, label] of timeRanges) {
    const from = filters[fromKey] ?? "";
    const to = filters[toKey] ?? "";
    if (from && to && from > to) errors.push(label + "最早時間不可晚於最晚時間。");
  }

  const durationRanges = [["outDurationMin", "outDurationMax", "去程飛行時間"]];
  if (tripType === "roundTrip") durationRanges.push(["returnDurationMin", "returnDurationMax", "回程飛行時間"]);
  for (const [minKey, maxKey, label] of durationRanges) {
    const min = filters[minKey] ?? "";
    const max = filters[maxKey] ?? "";
    for (const [value, side] of [[min, "最短"], [max, "最長"]]) {
      if (value === "") continue;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 48 || !Number.isInteger(number * 2)) {
        errors.push(label + side + "時間須介於 0 至 48 小時，並以半小時為單位。");
        break;
      }
    }
    if (min !== "" && max !== "" && Number(min) > Number(max)) errors.push(label + "最短時間不可大於最長時間。");
  }

  if (filters.maxPriceTWD !== "" && filters.maxPriceTWD != null) {
    const price = Number(filters.maxPriceTWD);
    if (!Number.isFinite(price) || price < 0 || !Number.isInteger(price / 100)) {
      errors.push("最高台幣總價須為 0 或以上，並以 NT$100 為單位。");
    }
  }
  return { valid: errors.length === 0, errors };
}

export function filterMockFlights(plans, filters = {}) {
  return plans.filter((plan) => {
    if (filters.airlineIds?.length && !plan.carriers.some((id) => filters.airlineIds.includes(id))) return false;
    if (filters.maxPriceTWD !== "" && filters.maxPriceTWD != null) {
      if (plan.totalTWD == null || plan.totalTWD > Number(filters.maxPriceTWD)) return false;
    }
    if (!inTimeWindow(plan.outbound.departureTimeLocal, filters.outDepartFrom, filters.outDepartTo)) return false;
    if (!inTimeWindow(plan.outbound.arrivalTimeLocal, filters.outArriveFrom, filters.outArriveTo)) return false;
    if (!inDurationWindow(plan.outbound.durationMinutes, filters.outDurationMin, filters.outDurationMax)) return false;
    if (plan.inbound) {
      if (!inTimeWindow(plan.inbound.departureTimeLocal, filters.returnDepartFrom, filters.returnDepartTo)) return false;
      if (!inTimeWindow(plan.inbound.arrivalTimeLocal, filters.returnArriveFrom, filters.returnArriveTo)) return false;
      if (!inDurationWindow(plan.inbound.durationMinutes, filters.returnDurationMin, filters.returnDurationMax)) return false;
    }
    return true;
  });
}

export function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return hours + " 小時" + (remaining ? " " + remaining + " 分" : "");
}
