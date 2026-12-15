import { FLIGHT_SEARCH_API_URL } from "./config.js";

export async function searchOfficialFlights(request) {
  if (!FLIGHT_SEARCH_API_URL) throw new Error("即時查價後端尚未設定。");
  let response;
  try {
    response = await fetch(FLIGHT_SEARCH_API_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request), cache: "no-store",
    });
  } catch {
    throw new Error("無法連線即時查價服務，請確認 Worker 已部署後重試。");
  }
  let data;
  try { data = await response.json(); } catch { throw new Error("查價服務回傳資料無法解析。"); }
  if (!response.ok || !data.ok || !Array.isArray(data.results)) {
    throw new Error(data.error || "即時航班查詢失敗，請稍後重試。");
  }
  return data;
}

export function hasOfficialSearchBackend() {
  return Boolean(FLIGHT_SEARCH_API_URL);
}
