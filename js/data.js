export const DATA_UPDATED_AT = "2026-11-30T04:00:00.000Z";

export const CITIES = [
  { id: "taipei", name: "台北", airportCodes: ["TPE", "TSA"] },
  { id: "tokyo", name: "東京", airportCodes: ["NRT", "HND"] },
  { id: "osaka", name: "大阪", airportCodes: ["KIX"] },
];

export const AIRPORTS = {
  TPE: { code: "TPE", name: "桃園國際機場", cityId: "taipei", timezone: "Asia/Taipei", utcOffsetMinutes: 480 },
  TSA: { code: "TSA", name: "台北松山機場", cityId: "taipei", timezone: "Asia/Taipei", utcOffsetMinutes: 480 },
  NRT: { code: "NRT", name: "成田國際機場", cityId: "tokyo", timezone: "Asia/Tokyo", utcOffsetMinutes: 540 },
  HND: { code: "HND", name: "東京羽田機場", cityId: "tokyo", timezone: "Asia/Tokyo", utcOffsetMinutes: 540 },
  KIX: { code: "KIX", name: "關西國際機場", cityId: "osaka", timezone: "Asia/Tokyo", utcOffsetMinutes: 540 },
  HKG: { code: "HKG", name: "香港國際機場", cityId: "hong-kong", timezone: "Asia/Hong_Kong", utcOffsetMinutes: 480 },
};

export const AIRLINES = {
  alpha: { id: "alpha", name: "晨光航空", code: "FA", colorClass: "carrier-alpha" },
  bravo: { id: "bravo", name: "海風航空", code: "FB", colorClass: "carrier-bravo" },
  charlie: { id: "charlie", name: "星野航空", code: "FC", colorClass: "carrier-charlie" },
};

export const EXCHANGE_RATES = {
  TWD: { rateToTWD: 1, asOf: "2026-11-30", sourceNote: "模擬匯率" },
  JPY: { rateToTWD: 0.22, asOf: "2026-11-30", sourceNote: "模擬匯率" },
  USD: { rateToTWD: 32.1, asOf: "2026-11-30", sourceNote: "模擬匯率" },
  // HKD intentionally has no mock rate to exercise the missing-rate state.
};

function segment(carrierId, flightNo, from, to, departureTime, durationMinutes) {
  return { carrierId, flightNo, from, to, departureTime, durationMinutes };
}

function directTemplate(id, from, to, carrierId, outboundNo, inboundNo, outboundTime, inboundTime, outboundMinutes, inboundMinutes, currency, oneWayAdult, returnAdult) {
  return {
    id,
    originAirport: from,
    destinationAirport: to,
    outbound: [segment(carrierId, outboundNo, from, to, outboundTime, outboundMinutes)],
    inbound: [segment(carrierId, inboundNo, to, from, inboundTime, inboundMinutes)],
    currency,
    oneWayFare: {
      adult: oneWayAdult,
      childUnder6: Math.round(oneWayAdult * 0.55),
      child6to11: Math.round(oneWayAdult * 0.72),
      infant: Math.round(oneWayAdult * 0.1),
    },
    returnFare: {
      adult: returnAdult,
      childUnder6: Math.round(returnAdult * 0.55),
      child6to11: Math.round(returnAdult * 0.72),
      infant: Math.round(returnAdult * 0.1),
    },
    taxIncluded: true,
    demoData: true,
    updatedAt: DATA_UPDATED_AT,
  };
}

export const TRIP_PLAN_TEMPLATES = [
  directTemplate("tpe-nrt-fa", "TPE", "NRT", "alpha", "FA101", "FA102", "08:10", "16:05", 190, 220, "TWD", 8900, 15800),
  directTemplate("tpe-nrt-fb", "TPE", "NRT", "bravo", "FB203", "FB204", "11:25", "20:10", 205, 235, "JPY", 36000, 64000),
  directTemplate("tpe-hnd-fa", "TPE", "HND", "alpha", "FA121", "FA122", "09:20", "17:40", 175, 205, "TWD", 9400, 16900),
  directTemplate("tsa-hnd-fb", "TSA", "HND", "bravo", "FB221", "FB222", "13:10", "19:15", 180, 210, "JPY", 38500, 68500),
  directTemplate("tpe-kix-fc", "TPE", "KIX", "charlie", "FC301", "FC302", "07:55", "18:25", 165, 195, "USD", 298, 535),
  directTemplate("tsa-kix-fa", "TSA", "KIX", "alpha", "FA321", "FA322", "10:15", "19:40", 175, 205, "TWD", 8200, 14600),
  {
    id: "tpe-nrt-mixed-transfer",
    originAirport: "TPE",
    destinationAirport: "NRT",
    outbound: [
      segment("alpha", "FA401", "TPE", "HKG", "08:00", 145),
      segment("bravo", "FB510", "HKG", "NRT", "12:20", 240),
    ],
    inbound: [
      segment("bravo", "FB511", "NRT", "HKG", "09:00", 300),
      segment("charlie", "FC420", "HKG", "TPE", "13:30", 110),
    ],
    currency: "USD",
    oneWayFare: { adult: 325, childUnder6: 205, child6to11: 255, infant: 35 },
    returnFare: { adult: 585, childUnder6: 370, child6to11: 465, infant: 62 },
    taxIncluded: true,
    demoData: true,
    updatedAt: DATA_UPDATED_AT,
  },
  {
    id: "tpe-kix-transfer-missing-rate",
    originAirport: "TPE",
    destinationAirport: "KIX",
    outbound: [
      segment("bravo", "FB601", "TPE", "HKG", "06:40", 145),
      segment("alpha", "FA612", "HKG", "KIX", "11:30", 220),
    ],
    inbound: [
      segment("alpha", "FA613", "KIX", "HKG", "10:00", 270),
      segment("charlie", "FC622", "HKG", "TPE", "14:45", 105),
    ],
    currency: "HKD",
    oneWayFare: { adult: 2480, childUnder6: 1580, child6to11: 1940, infant: 260 },
    returnFare: { adult: 4450, childUnder6: 2820, child6to11: 3480, infant: 470 },
    taxIncluded: true,
    demoData: true,
    updatedAt: DATA_UPDATED_AT,
  },
];

export const LOCATION_OPTIONS = CITIES.flatMap((city) => [
  { value: city.name + "（所有機場）", kind: "city", cityId: city.id },
  ...city.airportCodes.map((code) => ({
    value: AIRPORTS[code].name + " " + code,
    kind: "airport",
    airportCode: code,
  })),
]);

let airportCatalogLoaded = false;

export async function loadAirportCatalog() {
  if (airportCatalogLoaded) return true;
  try {
    const response = await fetch("./functions/airport-catalog.json", { cache: "no-cache" });
    if (!response.ok) return false;
    const catalog = await response.json();
    const cityIndex = new Map(CITIES.map((city) => [city.id, city]));
    for (const row of catalog.airports ?? []) {
      const code = row.code;
      const previous = AIRPORTS[code];
      const municipality = row.municipality?.trim() || row.region?.split("-").at(-1) || code;
      const countryCode = row.countryCode || "XX";
      const cityId = previous?.cityId ?? [countryCode, row.region || "", municipality].join(":").toLocaleLowerCase();
      let city = cityIndex.get(cityId);
      if (!city) {
        city = {
          id: cityId,
          name: municipality + (row.country ? ", " + row.country : ""),
          airportCodes: [],
        };
        cityIndex.set(cityId, city);
        CITIES.push(city);
        LOCATION_OPTIONS.push({ value: city.name + "（所有機場）", kind: "city", cityId });
      }
      if (!city.airportCodes.includes(code)) city.airportCodes.push(code);
      AIRPORTS[code] = {
        ...previous,
        code,
        name: previous?.name ?? row.name,
        cityId,
        municipality,
        countryCode,
        country: row.country || countryCode,
        latitude: row.latitude,
        longitude: row.longitude,
        type: row.type,
        timezone: previous?.timezone ?? "UTC",
        utcOffsetMinutes: previous?.utcOffsetMinutes ?? 0,
      };
      if (!previous) {
        LOCATION_OPTIONS.push({
          value: row.name + " " + code + " · " + municipality + ", " + (row.country || countryCode),
          kind: "airport",
          airportCode: code,
        });
      }
    }
    airportCatalogLoaded = true;
    return true;
  } catch {
    return false;
  }
}

export function getCityName(cityId) {
  return CITIES.find((city) => city.id === cityId)?.name ?? cityId;
}

export function airportLabel(code) {
  const airport = AIRPORTS[code];
  if (!airport) return code;
  const location = airport.municipality && airport.country
    ? " · " + airport.municipality + ", " + airport.country
    : "";
  return airport.name + " " + airport.code + location;
}
