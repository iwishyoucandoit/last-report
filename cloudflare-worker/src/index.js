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
function mapFlight(f, from, to, date) {
  const segments=f.segments||[];
  const first=segments[0], last=segments.at(-1);
  if (!first || !last || first.fromAirport.code!==from || last.toAirport.code!==to) return null;
  const d=first.departure.date;
  const departureDate=`${d.year}-${String(d.month).padStart(2,"0")}-${String(d.day).padStart(2,"0")}`;
  if (departureDate!==date) return null;
  const leg=makeLeg(segments);
  const price=Number(f.price);
  if (!leg || !Number.isFinite(price) || price<=0) return null;
  return {leg,price,airlines:f.airlines||[]};
}
function makeResult(out, inbound, req, index) {
  const carriers=[...new Set([...out.leg.carriers,...(inbound?.leg.carriers||[])])];
  const price=out.price+(inbound?.price||0);
  return { id:"google-"+index+"-"+out.leg.departureDate+"-"+(inbound?.leg.departureDate||"oneway"),
    tripType:inbound?"roundTrip":"oneWay", originAirport:out.leg.segments[0].from,
    destinationAirport:out.leg.segments.at(-1).to, outbound:out.leg, inbound:inbound?.leg||null,
    outboundDate:out.leg.departureDate, returnDate:inbound?.leg.departureDate||"",
    carriers, carrierNames:[...new Set([...out.airlines,...(inbound?.airlines||[])])],
    stops:out.leg.stops, transferAirports:out.leg.transferAirports,
    currency:"TWD", originalTotal:price, totalTWD:Math.round(price),
    exchangeRate:1, exchangeRateAsOf:null, taxIncluded:true, demoData:false,
    sourceName:inbound?"Google Flights 即時資料（去回程分開查價合計）":"Google Flights 即時票價",
    updatedAt:new Date().toISOString(),
    passengerCount:Number(req.adults)+Number(req.children||0)+Number(req.infants||0),
  };
}
async function searchLeg(from,to,date,req) {
  const keyUrl=new URL("https://farewise-cache.invalid/leg");
  keyUrl.searchParams.set("from",from);
  keyUrl.searchParams.set("to",to);
  keyUrl.searchParams.set("date",date);
  keyUrl.searchParams.set("adults",String(req.adults));
  keyUrl.searchParams.set("children",String(req.children||0));
  keyUrl.searchParams.set("infants",String(req.infants||0));
  keyUrl.searchParams.set("connections",String(Boolean(req.includeConnections)));
  const cacheKey=new Request(keyUrl.toString(),{method:"GET"});
  const cache=globalThis.caches?.default;
  if(cache) {
    const cached=await cache.match(cacheKey);
    if(cached) return cached.json();
  }
  const found=await fetchFlights({flights:[{date,fromAirport:from,toAirport:to}],trip:"one-way",seat:"economy",
    passengers:{adults:Number(req.adults),children:Number(req.children||0),infantsOnLap:Number(req.infants||0)},
    language:"zh-TW",currency:"TWD",region:"TW",maxStops:req.includeConnections?1:0},
    {transport:"rpc",timeoutMs:20000,retry:{attempts:0}});
  const flights=(found.flights||[]).map(f=>mapFlight(f,from,to,date)).filter(Boolean)
    .sort((a,b)=>a.price-b.price).slice(0,12);
  if(cache) await cache.put(cacheKey,new Response(JSON.stringify(flights),{
    headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=300"},
  }));
  return flights;
}

export default {
  async fetch(request) {
    const origin=request.headers.get("Origin")||"";
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:headersFor(origin)});
    if (request.method !== "POST") return json({ok:false,error:"只接受 POST 搜尋請求"},405,origin);
    try {
      const req=await request.json();
      if (!Array.isArray(req.originAirportCodes)||!Array.isArray(req.destinationAirportCodes)) return json({ok:false,error:"出發與目的機場格式無效"},400,origin);
      const dates=(a,b)=>{const x=[];for(let t=Date.parse(a+"T00:00:00Z");t<=Date.parse(b+"T00:00:00Z");t+=86400000)x.push(new Date(t).toISOString().slice(0,10));return x;};
      const allOutboundDates=dates(req.outboundStart,req.outboundEnd);
      const allReturnDates=req.tripType==="roundTrip"?dates(req.returnStart,req.returnEnd):[];
      const outboundDates=allOutboundDates.slice(0,3);
      const returnDates=allReturnDates.slice(0,3);
      const allAirportPairs=req.originAirportCodes.flatMap(from=>req.destinationAirportCodes.map(to=>({from,to})));
      const airportPairs=allAirportPairs.slice(0,3);
      const warnings=[];
      if(allOutboundDates.length>outboundDates.length || allReturnDates.length>returnDates.length)
        warnings.push("為避免單次查詢超量，每段日期最多查前三天。");
      if(allAirportPairs.length>airportPairs.length)
        warnings.push("為避免單次查詢超量，本次最多查前三組出發與目的機場。");
      const combos=[];
      for(const outboundDate of outboundDates) {
        const returns=req.tripType==="roundTrip"?returnDates:[null];
        for(const returnDate of returns) if(!returnDate||returnDate>outboundDate) combos.push({outboundDate,returnDate});
      }
      const results=[];
      const queriedLegs=new Map();
      const getLeg=(from,to,date)=>{
        const key=[from,to,date,req.adults,req.children||0,req.infants||0,Boolean(req.includeConnections)].join("|");
        if(!queriedLegs.has(key)) queriedLegs.set(key,searchLeg(from,to,date,req));
        return queriedLegs.get(key);
      };
      for(const {from,to} of airportPairs) for(const c of combos) {
        const outbound=await getLeg(from,to,c.outboundDate);
        if(c.returnDate) {
          const inbound=await getLeg(to,from,c.returnDate);
          const combinations=[];
          for(const out of outbound) for(const back of inbound) combinations.push(makeResult(out,back,req,0));
          combinations.sort((a,b)=>a.totalTWD-b.totalTWD);
          results.push(...combinations.slice(0,12).map((result,index)=>({...result,id:"google-"+(results.length+index)+"-"+result.outboundDate+"-"+result.returnDate})));
        } else {
          results.push(...outbound.map((out,index)=>makeResult(out,null,req,results.length+index)));
        }
      }
      return json({ok:true,results,warnings,fetchedAt:new Date().toISOString(),queryCount:queriedLegs.size},200,origin);
    } catch(e) {
      const message=e.status===429||/429|too many requests|rate limit/i.test(e.message||"")
        ?"Google Flights 暫時限制查詢頻率，請等幾分鐘後再試；此結果沒有使用模擬資料。"
        :/captcha/i.test(e.message||"")?"Google Flights 暫時要求驗證，請稍後再試。":e.message||"即時航班查詢失敗";
      return json({ok:false,error:message,results:[]},502,origin);
    }
  }
};
