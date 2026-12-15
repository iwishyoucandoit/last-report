import { fetchFlights } from "google-flights-scraper";

const allowedOrigins = new Set([
  "https://iwishyoucandoit.github.io",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
]);
const headersFor = (origin) => ({
  "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "null",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
});
const json = (data, status, origin) => new Response(JSON.stringify(data), { status, headers: headersFor(origin) });

function localDateTime(value) {
  const d = value.date, t = value.time;
  return `${d.year}-${String(d.month).padStart(2,"0")}-${String(d.day).padStart(2,"0")}T${String(t.hour).padStart(2,"0")}:${String(t.minute).padStart(2,"0")}:00`;
}
function makeLeg(segments) {
  if (!segments.length) return null;
  const mapped = segments.map((s) => {
    const dep = localDateTime(s.departure), arr = localDateTime(s.arrival);
    const carrierId = (s.flightNumber || "XX").replace(/[0-9].*$/, "") || "XX";
    return {
      carrierId, carrierName: s.operatingCarrier || carrierId, flightNo: s.flightNumber,
      from: s.fromAirport.code, to: s.toAirport.code,
      departureDate: dep.slice(0,10), arrivalDate: arr.slice(0,10),
      departureTime: dep.slice(11,16), departureTimeLocal: dep.slice(11,16), arrivalTimeLocal: arr.slice(11,16),
      departureUtc: new Date(dep+"Z").toISOString(), arrivalUtc: new Date(arr+"Z").toISOString(),
      durationMinutes: s.durationMinutes, fromName: s.fromAirport.name, toName: s.toAirport.name,
    };
  });
  const first = mapped[0], last = mapped.at(-1);
  return { segments: mapped, carriers: [...new Set(mapped.map(s=>s.carrierId))],
    transferAirports: mapped.slice(0,-1).map(s=>s.to), stops: mapped.length-1,
    departureUtc:first.departureUtc, arrivalUtc:last.arrivalUtc, departureDate:first.departureDate,
    departureTimeLocal:first.departureTimeLocal, arrivalDate:last.arrivalDate,
    arrivalTimeLocal:last.arrivalTimeLocal, durationMinutes:mapped.reduce((n,s)=>n+s.durationMinutes,0) };
}
function mapFlight(f, req, index) {
  const outSegs = f.segments.filter(s => {
    const d=s.departure.date; const date=`${d.year}-${String(d.month).padStart(2,"0")}-${String(d.day).padStart(2,"0")}`;
    return date === req.outboundDate;
  });
  const inSegs = req.returnDate ? f.segments.filter(s => !outSegs.includes(s)) : [];
  const outbound=makeLeg(outSegs), inbound=makeLeg(inSegs);
  if (!outbound) return null;
  const carriers=[...new Set([...outbound.carriers,...(inbound?.carriers||[])])];
  return { id:`google-${index}-${outbound.departureDate}-${inbound?.departureDate||"oneway"}`,
    tripType:inbound?"roundTrip":"oneWay", originAirport:outbound.segments[0].from,
    destinationAirport:outbound.segments.at(-1).to, outbound, inbound,
    outboundDate:outbound.departureDate, returnDate:inbound?.departureDate||"",
    carriers, carrierNames:f.airlines?.length?f.airlines:carriers,
    stops:outbound.stops, transferAirports:outbound.transferAirports,
    currency:"TWD", originalTotal:Number(f.price), totalTWD:Math.round(Number(f.price)),
    exchangeRate:1, exchangeRateAsOf:null, taxIncluded:true, demoData:false,
    sourceName:"Google Flights 即時票價", updatedAt:new Date().toISOString(),
    passengerCount:Number(req.adults)+Number(req.children||0)+Number(req.infants||0),
  };
}

export default {
  async fetch(request) {
    const origin=request.headers.get("Origin")||"";
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:headersFor(origin)});
    if (request.method !== "POST") return json({ok:false,error:"只接受 POST 搜尋請求"},405,origin);
    try {
      const req=await request.json();
      if (!Array.isArray(req.originAirportCodes)||!Array.isArray(req.destinationAirportCodes)) return json({ok:false,error:"出發與目的機場格式無效"},400,origin);
      const combos=[];
      const dates=(a,b)=>{const x=[];for(let t=Date.parse(a+"T00:00:00Z");t<=Date.parse(b+"T00:00:00Z");t+=86400000)x.push(new Date(t).toISOString().slice(0,10));return x;};
      for(const outboundDate of dates(req.outboundStart,req.outboundEnd)) {
        const returns=req.tripType==="roundTrip"?dates(req.returnStart,req.returnEnd):[null];
        for(const returnDate of returns) if(!returnDate||returnDate>outboundDate) combos.push({outboundDate,returnDate});
      }
      const results=[];
      for(const c of combos) for(const from of req.originAirportCodes) for(const to of req.destinationAirportCodes) {
        const legs=[{date:c.outboundDate,fromAirport:from,toAirport:to}];
        if(c.returnDate) legs.push({date:c.returnDate,fromAirport:to,toAirport:from});
        const found=await fetchFlights({flights:legs,trip:c.returnDate?"round-trip":"one-way",seat:"economy",
          passengers:{adults:Number(req.adults),children:Number(req.children||0),infantsOnLap:Number(req.infants||0)},
          language:"zh-TW",currency:"TWD",region:"TW",maxStops:req.includeConnections?1:0},{transport:"auto",timeoutMs:25000});
        for(const f of found.flights||[]) { const mapped=mapFlight(f,{...req,...c},results.length); if(mapped)results.push(mapped); }
      }
      return json({ok:true,results,warnings:[],fetchedAt:new Date().toISOString(),queryCount:combos.length},200,origin);
    } catch(e) {
      const message=/captcha/i.test(e.message)?"Google Flights 暫時要求驗證，請稍後再試。":e.message||"即時航班查詢失敗";
      return json({ok:false,error:message,results:[]},502,origin);
    }
  }
};
