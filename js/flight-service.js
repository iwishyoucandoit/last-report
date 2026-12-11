import { FLIGHT_SEARCH_API_URL } from "./config.js";

const SESSION_KEY = "farewise.flight-search.session.v1";
const SESSION_ID_KEY = "farewise.flight-search.session-id.v1";

function makeSessionId() {
  return globalThis.crypto?.randomUUID?.() ?? "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.random() * 16 | 0;
    return (char === "x" ? random : (random & 0x3 | 0x8)).toString(16);
  });
}

function getSessionId() {
  try {
    let id = globalThis.sessionStorage?.getItem(SESSION_ID_KEY);
    if (!id) {
      id = makeSessionId();
      globalThis.sessionStorage?.setItem(SESSION_ID_KEY, id);
    }
    return id;
  } catch {
    return makeSessionId();
  }
}

function clearPreviousSearch() {
  try {
    globalThis.sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    // Search still works in memory when browser storage is unavailable.
  }
}

function saveCurrentSearch(data) {
  try {
    globalThis.sessionStorage?.setItem(SESSION_KEY, JSON.stringify({
      fetchedAt: data.fetchedAt,
      searchRunId: data.searchRunId,
      queryCount: data.queryCount,
      queries: data.queries,
      results: data.results,
    }));
  } catch {
    // Search results remain available in the current page state.
  }
}

export async function searchOfficialFlights(request) {
  clearPreviousSearch();
  if (!FLIGHT_SEARCH_API_URL) {
    throw new Error("Firebase 搜尋後端尚未設定；目前仍使用範例資料。部署後端並設定 js/config.js 後，才會連線查詢官網票價。");
  }

  let response;
  try {
    response = await fetch(FLIGHT_SEARCH_API_URL, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...request, sessionId: getSessionId() }),
    });
  } catch {
    throw new Error("無法連線到 Firebase 搜尋後端，請稍後重試。");
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("搜尋後端回傳了無法讀取的資料。");
  }
  if (!response.ok || !payload.ok || !Array.isArray(payload.results)) {
    throw new Error(payload.error || payload.errors?.join(" ") || "官網搜尋暫時無法完成。");
  }
  const data = { ...payload, fetchedAt: payload.fetchedAt || new Date().toISOString() };
  saveCurrentSearch(data);
  return data;
}

export function hasOfficialSearchBackend() {
  return Boolean(FLIGHT_SEARCH_API_URL);
}
