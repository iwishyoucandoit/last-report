import {
  AIRLINES,
  AIRPORTS,
  CITIES,
  LOCATION_OPTIONS,
  airportLabel,
  getCityName,
  loadAirportCatalog,
} from "./data.js";
import {
  filterMockFlights,
  formatDuration,
  validateFlightFilters,
  validateSearchRequest,
} from "./search-engine.js";
import { hasOfficialSearchBackend, searchOfficialFlights } from "./flight-service.js";
import {
  deleteCloudSearch,
  friendlyFirebaseError,
  initializeFirebase,
  listCloudSearches,
  saveCloudSearch,
  signInWithGoogle,
  signOutUser,
} from "./firebase-service.js";

const byId = (id) => document.getElementById(id);
const auth = { currentUser: null };
const state = {
  tripType: "roundTrip",
  originAirportCodes: ["TPE"],
  destinationAirportCodes: ["NRT", "HND"],
  sortPriorities: ["price", "outboundDate", "returnDate"],
  allResults: [],
  currentRequest: null,
  dataSource: "mock",
  pendingSave: null,
  pendingAutoSaveEnable: false,
  autoSaveSearches: localStorage.getItem("farelog-auto-save-searches") === "true",
  restoreAirlineIds: [],
  savedSearches: [],
  toastTimer: null,
};

function dateAfter(days) {
  return isoDateAfter(todayIsoDate(), days);
}

function isoDateAfter(value, days) {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function todayIsoDate() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function clampDateInput(input) {
  if (!input.value) return;
  if (input.min && input.value < input.min) input.value = input.min;
  if (input.max && input.value > input.max) input.value = input.max;
}

function updateDatePlaceholders() {
  document.querySelectorAll(".date-input-wrap").forEach((wrapper) => {
    wrapper.classList.toggle("is-empty", !wrapper.querySelector("input").value);
  });
}

function updateDateConstraints() {
  const today = todayIsoDate();
  const outboundStartInput = byId("outbound-start");
  const outboundEnd = byId("outbound-end");
  const returnStart = byId("return-start");
  const returnEnd = byId("return-end");
  outboundStartInput.min = today;
  clampDateInput(outboundStartInput);
  const outboundStart = outboundStartInput.value;
  outboundEnd.min = outboundStart || today;
  outboundEnd.max = outboundStart ? isoDateAfter(outboundStart, 2) : "";
  clampDateInput(outboundEnd);
  const earliestReturn = outboundStart ? isoDateAfter(outboundStart, 1) : today;
  returnStart.min = earliestReturn > today ? earliestReturn : today;
  clampDateInput(returnStart);
  returnEnd.min = returnStart.value || returnStart.min;
  returnEnd.max = returnStart.value ? isoDateAfter(returnStart.value, 2) : "";
  clampDateInput(returnEnd);
  updateDatePlaceholders();
}

function setDefaultDates() {
  const out = dateAfter(35);
  const ret = dateAfter(42);
  byId("outbound-start").value = out;
  byId("outbound-end").value = out;
  byId("return-start").value = ret;
  byId("return-end").value = ret;
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[char]));
}

function formatDate(value, options = {}) {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  return new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric", weekday: options.weekday ? "short" : undefined, timeZone: "UTC" }).format(date);
}

function formatUpdatedTime(value) {
  return new Intl.DateTimeFormat("zh-TW", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

function formatMoney(amount, currency) {
  const rounded = Math.round(amount).toLocaleString("en-US");
  if (currency === "TWD") return "NT$" + rounded;
  if (currency === "JPY") return "¥" + rounded;
  if (currency === "HKD") return "HK$" + rounded;
  try {
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
      minimumFractionDigits: 0,
    }).format(amount);
  } catch {
    return amount.toLocaleString("zh-TW") + " " + currency;
  }
}

function toast(message) {
  const element = byId("toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => element.classList.remove("show"), 2200);
}

function fillLocationOptions() {
  const list = byId("location-options");
  list.innerHTML = LOCATION_OPTIONS.map((option) => '<option value="' + escapeHTML(option.value) + '"></option>').join("");
}

function airportChip(code, side) {
  return '<span class="airport-chip"><span>' + escapeHTML(airportLabel(code)) + '</span>'
    + '<button type="button" data-remove-airport="' + escapeHTML(code) + '" data-side="' + side + '" aria-label="移除 ' + escapeHTML(airportLabel(code)) + '">×</button></span>';
}

function renderAirportChips() {
  byId("origin-chips").innerHTML = state.originAirportCodes.map((code) => airportChip(code, "origin")).join("");
  byId("destination-chips").innerHTML = state.destinationAirportCodes.map((code) => airportChip(code, "destination")).join("");
}

function addLocation(side, rawValue) {
  const value = rawValue.trim();
  if (!value) return;
  const normalized = value.toLocaleUpperCase();
  const cityOption = LOCATION_OPTIONS.find((option) => option.kind === "city" && option.value === value);
  const airportOption = LOCATION_OPTIONS.find((option) => option.kind === "airport" && option.value === value);
  const codeMatch = AIRPORTS[normalized] ? { airportCode: normalized } : null;
  const option = cityOption ?? airportOption ?? codeMatch;
  if (!option) {
    toast("請從清單選擇城市、機場或 IATA 代碼。");
    return false;
  }
  const current = side === "origin" ? state.originAirportCodes : state.destinationAirportCodes;
  const additions = option.kind === "city"
    ? CITIES.find((city) => city.id === option.cityId).airportCodes
    : [option.airportCode];
  const next = [...new Set([...current, ...additions])];
  if (side === "origin") state.originAirportCodes = next;
  else state.destinationAirportCodes = next;
  renderAirportChips();
  if (side === "origin") byId("origin-input").value = "";
  else byId("destination-input").value = "";
  return true;
}

function collectRequest() {
  const childAgeInputs = [...document.querySelectorAll(".child-age-input")];
  return {
    tripType: state.tripType,
    originAirportCodes: state.originAirportCodes.slice(),
    destinationAirportCodes: state.destinationAirportCodes.slice(),
    outboundStart: byId("outbound-start").value,
    outboundEnd: byId("outbound-end").value,
    returnStart: byId("return-start").value,
    returnEnd: byId("return-end").value,
    adults: Number(byId("adult-count").value),
    children: Number(byId("child-count").value),
    infants: Number(byId("infant-count").value),
    childAges: childAgeInputs.map((input) => Number(input.value)),
    includeConnections: byId("include-connections").checked,
    cabin: "economy",
  };
}

function renderChildAgeInputs(restore = null) {
  const previousAges = restore ?? [...document.querySelectorAll(".child-age-input")].map((input) => input.value);
  const count = Math.max(0, Math.min(8, Number(byId("child-count").value) || 0));
  const container = byId("child-ages");
  if (!count) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }
  container.hidden = false;
  container.innerHTML = '<span class="child-ages-title">兒童搭機年齡</span>'
    + Array.from({ length: count }, (_, index) => {
      const value = previousAges[index] ?? 8;
      return '<label class="child-age-field" for="child-age-' + index + '">兒童 ' + (index + 1)
        + '<input class="child-age-input" id="child-age-' + index + '" type="number" min="2" max="11" value="' + escapeHTML(value) + '" required></label>';
    }).join("");
}

function showFormErrors(errors) {
  const box = byId("form-errors");
  document.querySelectorAll("#search-form [aria-invalid='true']").forEach((element) => element.removeAttribute("aria-invalid"));
  if (!errors.length) {
    box.hidden = true;
    box.innerHTML = "";
    document.querySelectorAll("[aria-invalid='true']").forEach((element) => element.removeAttribute("aria-invalid"));
    return;
  }
  box.hidden = false;
  box.innerHTML = "<ul>" + errors.map((message) => "<li>" + escapeHTML(message) + "</li>").join("") + "</ul>";
  const invalidDateInputs = new Set();
  for (const message of errors) {
    if (message.includes("去程") && message.includes("日期")) {
      invalidDateInputs.add("outbound-start");
      invalidDateInputs.add("outbound-end");
    }
    if (message.includes("回程") && message.includes("日期")) {
      invalidDateInputs.add("return-start");
      invalidDateInputs.add("return-end");
    }
  }
  invalidDateInputs.forEach((id) => byId(id).setAttribute("aria-invalid", "true"));
  const firstInvalid = document.querySelector("#search-form input:invalid, #search-form [aria-invalid='true']");
  firstInvalid?.focus();
}

function setTripType(type, refreshResults = true) {
  state.tripType = type;
  document.querySelectorAll(".trip-option").forEach((button) => {
    const active = button.dataset.trip === type;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  byId("return-field").classList.toggle("is-hidden", type === "oneWay");
  byId("return-filters").hidden = type === "oneWay";
  byId("return-duration-fields").hidden = type === "oneWay";
  if (type === "oneWay") {
    byId("return-start").required = false;
    byId("return-end").required = false;
  } else {
    byId("return-start").required = true;
    byId("return-end").required = true;
  }
  showFormErrors([]);
  if (refreshResults && state.currentRequest) runSearch();
}

function readFilters() {
  return {
    airlineIds: [...document.querySelectorAll(".airline-filter:checked")].map((input) => input.value),
    outDepartFrom: byId("out-depart-from").value,
    outDepartTo: byId("out-depart-to").value,
    outArriveFrom: byId("out-arrive-from").value,
    outArriveTo: byId("out-arrive-to").value,
    returnDepartFrom: byId("return-depart-from").value,
    returnDepartTo: byId("return-depart-to").value,
    returnArriveFrom: byId("return-arrive-from").value,
    returnArriveTo: byId("return-arrive-to").value,
    outDurationMin: byId("out-duration-min").value,
    outDurationMax: byId("out-duration-max").value,
    returnDurationMin: byId("return-duration-min").value,
    returnDurationMax: byId("return-duration-max").value,
    maxPriceTWD: byId("max-price").value,
  };
}

function clearFilters() {
  document.querySelectorAll(".filter-content input").forEach((input) => {
    if (input.type === "checkbox") input.checked = false;
    else input.value = "";
  });
  applyFilters();
  toast("篩選條件已清除。");
}

function renderAirlineFilters() {
  const selected = new Set([...document.querySelectorAll(".airline-filter:checked")].map((input) => input.value));
  state.restoreAirlineIds.forEach((id) => selected.add(id));
  const counts = new Map();
  state.allResults.forEach((plan) => plan.carriers.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1)));
  selected.forEach((id) => { if (!counts.has(id)) counts.set(id, 0); });
  const entries = [...counts.entries()].sort((a, b) => (AIRLINES[a[0]]?.name ?? a[0]).localeCompare(AIRLINES[b[0]]?.name ?? b[0], "zh-Hant"));
  byId("airline-filters").innerHTML = entries.length
    ? entries.map(([id, count]) => '<label class="filter-check"><input class="airline-filter" type="checkbox" value="' + escapeHTML(id) + '"'
      + (selected.has(id) ? " checked" : "") + '><span>' + escapeHTML(AIRLINES[id]?.name ?? id) + '</span><small>' + count + "</small></label>").join("")
    : '<span class="field-help">目前沒有可篩選的航班</span>';
  state.restoreAirlineIds = [];
}

function carrierNamesFor(leg) {
  return [...new Set(leg.segments.map((segment) => segment.carrierId))].map((id) => AIRLINES[id]?.name ?? id);
}

function renderLeg(leg, title) {
  if (!leg) return "";
  const carrierIds = [...new Set(leg.segments.map((segment) => segment.carrierId))];
  const primaryCarrier = AIRLINES[carrierIds[0]] ?? { code: carrierIds[0], colorClass: "carrier-generic" };
  const carrierText = carrierNamesFor(leg).join(" ＋ ");
  const flightText = leg.segments.map((segment) => segment.flightNo).join(" + ");
  const from = AIRPORTS[leg.segments[0].from];
  const to = AIRPORTS[leg.segments.at(-1).to];
  const stopText = leg.stops
    ? "轉機 " + leg.stops + " 次 · " + leg.transferAirports.map((code) => code + " " + (AIRPORTS[code]?.name ?? "")).join("、")
    : "直飛";
  const stopClass = leg.stops ? "" : " direct";
  return '<section class="flight-leg" aria-label="' + title + '">'
    + '<div class="leg-heading"><span class="carrier-avatar ' + primaryCarrier.colorClass + '">' + escapeHTML(primaryCarrier.code) + '</span>'
    + '<div class="leg-carriers">' + escapeHTML(carrierText) + '<small>' + escapeHTML(flightText) + " · " + title + "</small></div></div>"
    + '<div class="leg-route"><div class="time-block"><div class="time-value">' + escapeHTML(leg.departureTimeLocal) + '</div>'
    + '<div class="airport-value">' + escapeHTML(leg.segments[0].from) + " " + escapeHTML(from?.name ?? "") + "<br>" + escapeHTML(formatDate(leg.departureDate, { weekday: true })) + "</div></div>"
    + '<div class="route-track"><div class="route-duration">' + escapeHTML(formatDuration(leg.durationMinutes)) + '</div><div class="route-line"></div>'
    + '<span class="route-plane" aria-hidden="true">✈</span><div class="route-stops' + stopClass + '">' + escapeHTML(stopText) + "</div></div>"
    + '<div class="time-block"><div class="time-value">' + escapeHTML(leg.arrivalTimeLocal) + '</div>'
    + '<div class="airport-value">' + escapeHTML(leg.segments.at(-1).to) + " " + escapeHTML(to?.name ?? "") + "<br>" + escapeHTML(formatDate(leg.arrivalDate, { weekday: true }))
    + (leg.arrivalDate !== leg.departureDate ? " <b>+1 日</b>" : "") + "</div></div></div></section>";
}

function renderSegment(segment) {
  const carrier = AIRLINES[segment.carrierId] ?? { name: segment.carrierId };
  const from = AIRPORTS[segment.from];
  const to = AIRPORTS[segment.to];
  return '<div class="segment-line"><span class="segment-time">' + escapeHTML(segment.departureTimeLocal) + '</span>'
    + '<span class="segment-info"><strong>' + escapeHTML(carrier.name) + " " + escapeHTML(segment.flightNo) + "</strong>　"
    + escapeHTML(segment.from) + " " + escapeHTML(from?.name ?? "") + " → " + escapeHTML(segment.to) + " " + escapeHTML(to?.name ?? "")
    + '<small>' + escapeHTML(formatDate(segment.departureDate, { weekday: true })) + " · " + escapeHTML(formatDuration(segment.durationMinutes)) + " · 當地時間</small></span></div>";
}

function renderLegDetails(leg, title) {
  if (!leg) return "";
  return '<section class="details-leg"><h4>' + title + " · " + escapeHTML(formatDate(leg.departureDate, { weekday: true })) + "</h4>"
    + leg.segments.map(renderSegment).join("") + "</section>";
}

function renderCard(plan) {
  const fareOriginal = formatMoney(plan.originalTotal, plan.currency);
  const fareTWD = plan.totalTWD == null ? "暫無台幣換算" : formatMoney(plan.totalTWD, "TWD");
  const returnText = plan.inbound ? "來回" : "單程";
  const fareTitle = plan.inbound && plan.sourceName?.includes("分開查價合計")
    ? "去回程單程票價合計"
    : returnText + "總價";
  const carrierNames = plan.carrierNames ?? plan.carriers.map((id) => AIRLINES[id]?.name ?? id);
  const mixedTransfer = plan.demoData
    ? (plan.carriers.length > 1 ? "跨航空公司示範行程" : "範例行程")
    : (plan.carriers.length > 1 ? "多家航空公司" : "外部即時票價");
  const dateSummary = plan.inbound ? formatDate(plan.outboundDate) + " – " + formatDate(plan.returnDate) : formatDate(plan.outboundDate);
  const details = renderLegDetails(plan.outbound, "去程") + renderLegDetails(plan.inbound, "回程");
  return '<article class="flight-card" data-plan-id="' + escapeHTML(plan.id) + '">'
    + '<div class="flight-main' + (plan.inbound ? "" : " one-way") + '">' + renderLeg(plan.outbound, "去程") + renderLeg(plan.inbound, "回程")
    + '<div class="fare-box"><span class="sample-pill">' + (plan.demoData ? "範例資料" : escapeHTML(plan.sourceName || "外部即時票價")) + '</span><div class="fare-title">' + fareTitle + " · 經濟艙 · " + plan.passengerCount + " 位旅客</div>"
    + '<div class="fare-twd">' + escapeHTML(fareTWD) + '</div><div class="fare-original">原幣 ' + escapeHTML(fareOriginal) + "</div>"
    + '<div class="fare-meta">' + escapeHTML(mixedTransfer) + (plan.exchangeRateAsOf ? " · 匯率 " + escapeHTML(plan.exchangeRateAsOf) : " · 匯率未設定") + "</div>"
    + (plan.taxIncluded ? '<span class="tax-chip">含稅</span>' : "") + "</div></div>"
    + '<div class="card-footer"><span>經濟艙</span><span>' + (plan.stops ? "去程轉機 " + plan.stops + " 次" : "去程直飛")
    + '</span><span>' + escapeHTML(carrierNames.join(" ＋ ")) + '</span><span class="card-date">' + escapeHTML(dateSummary) + '</span>'
    + '<button type="button" class="details-toggle" aria-expanded="false">航班詳情　⌄</button></div>'
    + '<div class="flight-details"><div class="details-grid">' + details + '</div>'
    + '<div class="details-foot">資料來源：' + (plan.demoData ? "本機模擬資料" : escapeHTML(plan.sourceName || "外部即時票價")) + " · 更新 " + escapeHTML(formatDate((plan.updatedAt ?? new Date().toISOString()).slice(0, 10))) + " · 價格以來源最新報價為準 · 所有時間為機場當地時間</div></div></article>";
}

const SORT_PRIORITY_LABELS = {
  price: "價格低",
  outboundDate: "去程日期",
  returnDate: "回程日期",
};

function sortFlights(plans) {
  return [...plans].sort((a, b) => {
    for (const key of state.sortPriorities) {
      let order = 0;
      if (key === "price") {
        const priceA = a.totalTWD == null ? Infinity : Number(a.totalTWD);
        const priceB = b.totalTWD == null ? Infinity : Number(b.totalTWD);
        order = priceA - priceB;
      } else {
        order = String(a[key] ?? "").localeCompare(String(b[key] ?? ""));
      }
      if (order) return order;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}

function renderSortPriorities() {
  const list = byId("sort-priority-list");
  list.innerHTML = state.sortPriorities.map((key, index) => {
    const label = SORT_PRIORITY_LABELS[key];
    return '<li class="sort-priority-item"><span class="sort-priority-number">' + (index + 1) + '</span>'
      + '<span class="sort-priority-label">' + label + '</span><span class="sort-move-buttons">'
      + '<button type="button" class="sort-move-button" data-sort-index="' + index + '" data-sort-step="-1" aria-label="將' + label + '優先順序提前"' + (index === 0 ? " disabled" : "") + '>↑</button>'
      + '<button type="button" class="sort-move-button" data-sort-index="' + index + '" data-sort-step="1" aria-label="將' + label + '優先順序往後"' + (index === state.sortPriorities.length - 1 ? " disabled" : "") + '>↓</button>'
      + '</span></li>';
  }).join("");
}

function moveSortPriority(index, step) {
  const nextIndex = index + step;
  if (nextIndex < 0 || nextIndex >= state.sortPriorities.length) return;
  [state.sortPriorities[index], state.sortPriorities[nextIndex]] = [state.sortPriorities[nextIndex], state.sortPriorities[index]];
  renderSortPriorities();
  applyFilters();
}

function applyFilters() {
  const filters = readFilters();
  const validation = validateFlightFilters(filters, state.tripType);
  const errorBox = byId("filter-errors");
  document.querySelectorAll(".filter-content input[aria-invalid='true']").forEach((input) => input.removeAttribute("aria-invalid"));
  if (!validation.valid) {
    errorBox.hidden = false;
    errorBox.innerHTML = "<ul>" + validation.errors.map((message) => "<li>" + escapeHTML(message) + "</li>").join("") + "</ul>";
    const fields = [
      [["out-depart-from", "out-depart-to"], "去程起飛"],
      [["out-arrive-from", "out-arrive-to"], "去程抵達"],
      [["return-depart-from", "return-depart-to"], "回程起飛"],
      [["return-arrive-from", "return-arrive-to"], "回程抵達"],
      [["out-duration-min", "out-duration-max"], "去程飛行時間"],
      [["return-duration-min", "return-duration-max"], "回程飛行時間"],
      [["max-price"], "最高台幣總價"],
    ];
    for (const message of validation.errors) {
      for (const [ids, label] of fields) {
        if (message.includes(label)) ids.forEach((id) => byId(id).setAttribute("aria-invalid", "true"));
      }
    }
    byId("result-status").textContent = "請修正篩選條件";
    return [];
  }
  errorBox.hidden = true;
  errorBox.innerHTML = "";
  const filtered = sortFlights(filterMockFlights(state.allResults, filters));
  byId("results-list").innerHTML = filtered.map(renderCard).join("");
  byId("result-count").textContent = filtered.length + " 筆結果";
  byId("empty-state").hidden = filtered.length > 0 || !state.currentRequest;
  byId("result-status").textContent = state.currentRequest
    ? "顯示 " + filtered.length + " 筆，共 " + state.allResults.length + " 筆搜尋結果"
    : "尚未搜尋";
  return filtered;
}

function renderSearchSummary(request) {
  const originNames = [...new Set(request.originAirportCodes.map((code) => getCityName(AIRPORTS[code].cityId)))].join("、");
  const destinationNames = [...new Set(request.destinationAirportCodes.map((code) => getCityName(AIRPORTS[code].cityId)))].join("、");
  const tripText = request.tripType === "roundTrip" ? "來回" : "單程";
  const dateText = request.tripType === "roundTrip"
    ? formatDate(request.outboundStart) + "–" + formatDate(request.outboundEnd) + " 去程 · " + formatDate(request.returnStart) + "–" + formatDate(request.returnEnd) + " 回程"
    : formatDate(request.outboundStart) + "–" + formatDate(request.outboundEnd);
  byId("search-summary").textContent = originNames + " → " + destinationNames + " · " + tripText + " · " + dateText;
}

async function runSearch() {
  const request = collectRequest();
  const validation = validateSearchRequest(request);
  if (!validation.valid) {
    showFormErrors(validation.errors);
    return false;
  }
  showFormErrors([]);
  state.currentRequest = request;
  if (state.autoSaveSearches && auth.currentUser) {
    saveCloudSearch(auth.currentUser.uid, {
      label: "自動記錄 · " + makeSearchLabel(request),
      searchCriteria: serializableCriteria(request),
      filters: { ...readFilters(), sortPriorities: state.sortPriorities.slice() },
    }).then(() => {
      toast("查詢條件已自動記錄。");
    }).catch((error) => {
      console.error("Could not automatically save flight search.", error);
      toast("查詢已送出，但自動存檔失敗：" + friendlyFirebaseError(error));
    });
  } else if (state.autoSaveSearches) {
    toast("自動存檔已開啟，但請先登入 Google 才能同步到雲端。");
  }
  byId("loading-state").hidden = false;
  byId("empty-state").hidden = true;
  byId("search-error").hidden = true;
  byId("results-list").innerHTML = "";
  const useOfficialData = hasOfficialSearchBackend();
  byId("result-status").textContent = useOfficialData ? "正在查詢即時票價…" : "即時查價服務尚未設定";
  try {
    if (!useOfficialData) throw new Error("即時查價服務尚未設定，無法搜尋外部航班票價。");
    const result = await searchOfficialFlights(request);
    if (!result.ok) {
      showFormErrors(result.errors);
      byId("loading-state").hidden = true;
      return false;
    }
    state.allResults = result.results;
    state.dataSource = useOfficialData ? "official" : "mock";
    renderSearchSummary(request);
    renderAirlineFilters();
    applyFilters();
    const now = new Date();
    const searchWarnings = Array.isArray(result.warnings) && result.warnings.length
      ? " · " + result.warnings.join(" ")
      : "";
    byId("search-updated").textContent = "外部即時來源 " + (result.results.length ?? 0) + " 筆 · " + formatUpdatedTime(result.fetchedAt ?? now) + searchWarnings;
    byId("loading-state").hidden = true;
    byId("search-error").hidden = true;
    return true;
  } catch (error) {
    byId("loading-state").hidden = true;
    byId("search-error").hidden = false;
    byId("search-error").querySelector("p").textContent = error.message || "搜尋暫時無法完成，請稍後重試。";
    byId("result-status").textContent = "搜尋未完成";
    return false;
  }
}

function makeSearchLabel(request) {
  const origin = getCityName(AIRPORTS[request.originAirportCodes[0]].cityId);
  const destination = getCityName(AIRPORTS[request.destinationAirportCodes[0]].cityId);
  const date = request.tripType === "roundTrip" ? request.returnStart : request.outboundStart;
  return origin + " → " + destination + " · " + formatDate(date) + (request.tripType === "roundTrip" ? " 來回" : " 單程");
}

function serializableCriteria(request) {
  return {
    tripType: request.tripType,
    originAirportCodes: request.originAirportCodes,
    destinationAirportCodes: request.destinationAirportCodes,
    outboundStart: request.outboundStart,
    outboundEnd: request.outboundEnd,
    returnStart: request.tripType === "roundTrip" ? request.returnStart : "",
    returnEnd: request.tripType === "roundTrip" ? request.returnEnd : "",
    adults: request.adults,
    children: request.children,
    infants: request.infants,
    childAges: request.childAges.slice(),
    includeConnections: request.includeConnections,
    cabin: "economy",
  };
}

async function saveCurrentSearch(request = state.currentRequest ?? collectRequest()) {
  const validation = validateSearchRequest(request);
  if (!validation.valid) {
    showFormErrors(validation.errors);
    return;
  }
  if (!auth.currentUser) {
    state.pendingSave = request;
    byId("auth-dialog").showModal();
    return;
  }
  try {
    await saveCloudSearch(auth.currentUser.uid, {
      label: makeSearchLabel(request),
      searchCriteria: serializableCriteria(request),
      filters: { ...readFilters(), sortPriorities: state.sortPriorities.slice() },
    });
    toast("搜尋條件已保存到雲端。");
  } catch (error) {
    toast(friendlyFirebaseError(error));
  }
}

function renderAccount() {
  const user = auth.currentUser;
  byId("login-button").textContent = user ? "登出" : "Google 登入";
  byId("login-button").setAttribute("aria-label", user ? "登出 " + (user.displayName || user.email || "Google 帳號") : "使用 Google 帳號登入");
  byId("saved-searches-button").hidden = !user;
}

function renderAutoSaveToggle() {
  const button = byId("auto-save-toggle");
  button.classList.toggle("is-active", state.autoSaveSearches);
  button.setAttribute("aria-pressed", String(state.autoSaveSearches));
  button.textContent = state.autoSaveSearches ? "自動存檔：開啟" : "自動存檔：關閉";
}

async function displaySavedSearches() {
  try {
    const saved = auth.currentUser ? await listCloudSearches(auth.currentUser.uid) : [];
    state.savedSearches = saved;
    byId("saved-empty").hidden = saved.length > 0;
    byId("saved-list").innerHTML = saved.map((item) => {
      const criteria = item.searchCriteria;
      const dateText = criteria.tripType === "roundTrip"
        ? formatDate(criteria.outboundStart) + "–" + formatDate(criteria.outboundEnd) + " 去程 · " + formatDate(criteria.returnStart) + "–" + formatDate(criteria.returnEnd) + " 回程"
        : formatDate(criteria.outboundStart) + "–" + formatDate(criteria.outboundEnd);
      return '<article class="saved-item"><div><h3>' + escapeHTML(item.label) + '</h3><p>' + escapeHTML(dateText) + " · 建立於 " + escapeHTML(formatDate(item.createdAt.slice(0, 10))) + '</p></div>'
        + '<div class="saved-actions"><button class="saved-apply" type="button" data-apply-saved="' + escapeHTML(item.id) + '">套用</button>'
        + '<button class="saved-delete" type="button" data-delete-saved="' + escapeHTML(item.id) + '">刪除</button></div></article>';
    }).join("");
  } catch (error) {
    toast(friendlyFirebaseError(error));
  }
}

function applySavedSearch(item) {
  const criteria = item?.searchCriteria;
  if (!criteria || !Array.isArray(criteria.originAirportCodes) || !Array.isArray(criteria.destinationAirportCodes)) {
    toast("這筆保存搜尋的資料格式不完整。");
    return;
  }

  setTripType(criteria.tripType === "oneWay" ? "oneWay" : "roundTrip", false);
  state.originAirportCodes = criteria.originAirportCodes.filter((code) => AIRPORTS[code]);
  state.destinationAirportCodes = criteria.destinationAirportCodes.filter((code) => AIRPORTS[code]);
  if (!state.originAirportCodes.length || !state.destinationAirportCodes.length) {
    toast("保存的機場資料已不在目前清單中，無法套用。");
    return;
  }
  renderAirportChips();
  byId("outbound-start").value = criteria.outboundStart || "";
  byId("outbound-end").value = criteria.outboundEnd || "";
  byId("return-start").value = criteria.returnStart || "";
  byId("return-end").value = criteria.returnEnd || "";
  updateDateConstraints();
  // Restore the stored dates after constraint updates so they are not silently shifted.
  byId("outbound-start").value = criteria.outboundStart || "";
  byId("outbound-end").value = criteria.outboundEnd || "";
  byId("return-start").value = criteria.returnStart || "";
  byId("return-end").value = criteria.returnEnd || "";
  updateDatePlaceholders();
  byId("adult-count").value = String(criteria.adults ?? 1);
  byId("child-count").value = String(criteria.children ?? 0);
  byId("infant-count").value = String(criteria.infants ?? 0);
  renderChildAgeInputs(Array.isArray(criteria.childAges) ? criteria.childAges : []);
  byId("include-connections").checked = Boolean(criteria.includeConnections);

  const filters = item.filters ?? {};
  resetFilterFields();
  const filterFields = {
    "out-depart-from": "outDepartFrom",
    "out-depart-to": "outDepartTo",
    "out-arrive-from": "outArriveFrom",
    "out-arrive-to": "outArriveTo",
    "return-depart-from": "returnDepartFrom",
    "return-depart-to": "returnDepartTo",
    "return-arrive-from": "returnArriveFrom",
    "return-arrive-to": "returnArriveTo",
    "out-duration-min": "outDurationMin",
    "out-duration-max": "outDurationMax",
    "return-duration-min": "returnDurationMin",
    "return-duration-max": "returnDurationMax",
    "max-price": "maxPriceTWD",
  };
  Object.entries(filterFields).forEach(([id, key]) => {
    if (filters[key] !== undefined && filters[key] !== null) byId(id).value = String(filters[key]);
  });
  state.restoreAirlineIds = Array.isArray(filters.airlineIds) ? filters.airlineIds : [];
  if (Array.isArray(filters.sortPriorities) && filters.sortPriorities.length === state.sortPriorities.length) {
    state.sortPriorities = filters.sortPriorities.slice();
    renderSortPriorities();
  }
  state.currentRequest = null;
  state.allResults = [];
  renderAirlineFilters();
  byId("results-list").innerHTML = "";
  byId("result-count").textContent = "尚未查詢";
  byId("result-status").textContent = "已載入保存條件，尚未重新查詢";
  byId("search-summary").textContent = "搜尋條件已套用；按上方「搜尋航班」後才會查詢。";
  byId("empty-state").hidden = true;
  byId("search-error").hidden = true;
  byId("loading-state").hidden = true;
  byId("search-updated").textContent = "";
  byId("saved-dialog").close();
  byId("search-form").scrollIntoView({ behavior: "smooth", block: "start" });
  toast("已套用保存條件；尚未重新查詢航班。");
}

function resetFilterFields() {
  document.querySelectorAll(".filter-content input").forEach((input) => {
    if (input.type === "checkbox") input.checked = false;
    else input.value = "";
  });
}

function wireEvents() {
  document.querySelectorAll(".trip-option").forEach((button) => button.addEventListener("click", () => setTripType(button.dataset.trip)));
  byId("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    runSearch();
  });
  ["outbound-start", "outbound-end", "return-start", "return-end"].forEach((id) => {
    byId(id).addEventListener("input", updateDateConstraints);
    byId(id).addEventListener("change", updateDateConstraints);
  });
  byId("origin-input").addEventListener("change", (event) => addLocation("origin", event.target.value));
  byId("destination-input").addEventListener("change", (event) => addLocation("destination", event.target.value));
  ["origin-input", "destination-input"].forEach((id) => byId(id).addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addLocation(id === "origin-input" ? "origin" : "destination", event.currentTarget.value);
    }
  }));
  byId("swap-locations").addEventListener("click", () => {
    [state.originAirportCodes, state.destinationAirportCodes] = [state.destinationAirportCodes, state.originAirportCodes];
    renderAirportChips();
    toast("已交換機場群。");
  });
  document.addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-remove-airport]");
    if (!removeButton) return;
    const side = removeButton.dataset.side;
    const list = side === "origin" ? state.originAirportCodes : state.destinationAirportCodes;
    if (list.length <= 1) {
      toast("出發與目的地至少各保留一個機場。");
      return;
    }
    if (side === "origin") state.originAirportCodes = list.filter((code) => code !== removeButton.dataset.removeAirport);
    else state.destinationAirportCodes = list.filter((code) => code !== removeButton.dataset.removeAirport);
    renderAirportChips();
  });
  document.querySelectorAll("[data-stepper]").forEach((button) => button.addEventListener("click", () => {
    const input = byId(button.dataset.stepper);
    const min = Number(input.min);
    const max = Number(input.max);
    if (input.id === "infant-count" && Number(button.dataset.delta) > 0
        && Number(input.value || 0) >= Number(byId("adult-count").value)) {
      toast("嬰兒人數不可多於成人數。");
      return;
    }
    input.value = String(Math.max(min, Math.min(max, Number(input.value || 0) + Number(button.dataset.delta))));
    if (input.id === "adult-count") {
      const infantInput = byId("infant-count");
      const infantCount = Number(infantInput.value || 0);
      infantInput.value = String(Math.min(infantCount, Number(input.value)));
      if (infantCount > Number(input.value)) toast("成人數減少，已將嬰兒人數調整為不多於成人數。");
    }
    if (input.id === "infant-count") {
      input.value = String(Math.min(Number(input.value), Number(byId("adult-count").value)));
    }
    if (input.id === "child-count") renderChildAgeInputs();
  }));
  byId("child-count").addEventListener("input", () => renderChildAgeInputs());
  byId("save-search-button").addEventListener("click", () => saveCurrentSearch());
  byId("auto-save-toggle").addEventListener("click", () => {
    if (state.autoSaveSearches) {
      state.autoSaveSearches = false;
      localStorage.setItem("farelog-auto-save-searches", "false");
      renderAutoSaveToggle();
      toast("已關閉自動存檔。");
      return;
    }
    if (!auth.currentUser) {
      state.pendingAutoSaveEnable = true;
      byId("auth-dialog").showModal();
      toast("請先登入 Google，才能自動存檔到雲端。");
      return;
    }
    state.autoSaveSearches = true;
    localStorage.setItem("farelog-auto-save-searches", "true");
    renderAutoSaveToggle();
    toast("已開啟自動存檔；送出搜尋後會記錄條件。");
  });
  byId("login-button").addEventListener("click", async () => {
    if (auth.currentUser) {
      try {
        await signOutUser();
        auth.currentUser = null;
        renderAccount();
        toast("已登出。");
      } catch (error) {
        toast(friendlyFirebaseError(error));
      }
    } else {
      byId("auth-dialog").showModal();
    }
  });
  byId("google-login-button").addEventListener("click", async () => {
    const button = byId("google-login-button");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      auth.currentUser = await signInWithGoogle();
      renderAccount();
      byId("auth-dialog").close();
      toast("Google 帳號登入成功。");
      if (state.pendingAutoSaveEnable) {
        state.pendingAutoSaveEnable = false;
        state.autoSaveSearches = true;
        localStorage.setItem("farelog-auto-save-searches", "true");
        renderAutoSaveToggle();
        toast("已登入並開啟自動存檔。");
      }
      if (state.pendingSave) {
        const pending = state.pendingSave;
        state.pendingSave = null;
        await saveCurrentSearch(pending);
      }
    } catch (error) {
      toast(friendlyFirebaseError(error));
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  });
  byId("saved-searches-button").addEventListener("click", () => {
    displaySavedSearches();
    byId("saved-dialog").showModal();
  });
  document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => byId(button.dataset.closeDialog).close()));
  byId("saved-list").addEventListener("click", async (event) => {
    const applyButton = event.target.closest("[data-apply-saved]");
    if (applyButton) {
      const selected = state.savedSearches.find((item) => item.id === applyButton.dataset.applySaved);
      if (selected) applySavedSearch(selected);
      else toast("找不到這筆保存搜尋，請重新整理清單。");
      return;
    }
    const button = event.target.closest("[data-delete-saved]");
    if (!button || !auth.currentUser) return;
    try {
      await deleteCloudSearch(auth.currentUser.uid, button.dataset.deleteSaved);
      await displaySavedSearches();
      toast("已刪除雲端搜尋條件。");
    } catch (error) {
      toast(friendlyFirebaseError(error));
    }
  });
  byId("results-list").addEventListener("click", (event) => {
    const button = event.target.closest(".details-toggle");
    if (!button) return;
    const card = button.closest(".flight-card");
    const open = card.classList.toggle("is-open");
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "收合詳情　⌃" : "航班詳情　⌄";
  });
  byId("clear-filters").addEventListener("click", clearFilters);
  byId("sort-priority-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-sort-index][data-sort-step]");
    if (!button || button.disabled) return;
    moveSortPriority(Number(button.dataset.sortIndex), Number(button.dataset.sortStep));
  });
  document.querySelector(".filter-content").addEventListener("input", applyFilters);
  document.querySelector(".filter-content").addEventListener("change", applyFilters);
  byId("retry-search").addEventListener("click", runSearch);
  byId("retry-search-error").addEventListener("click", runSearch);
}

async function initialize() {
  await loadAirportCatalog();
  fillLocationOptions();
  renderAirportChips();
  setDefaultDates();
  updateDateConstraints();
  renderChildAgeInputs();
  renderSortPriorities();
  renderAccount();
  renderAutoSaveToggle();
  try {
    await initializeFirebase((user) => {
      auth.currentUser = user;
      renderAccount();
    });
  } catch (error) {
    console.error("Firebase could not be initialized.", error);
  }
  const sourceNote = document.querySelector("#demo-notice-copy");
  if (sourceNote && hasOfficialSearchBackend()) {
    sourceNote.innerHTML = "<strong>外部即時票價</strong> 可搜尋不同國家與地區的航線；價格與供位以查詢來源為準。";
    byId("site-data-note").textContent = "航班與票價由外部搜尋來源提供，實際供位與價格以來源為準。";
  }
  wireEvents();
  runSearch();
}

initialize();
