// Read-only diagnostics: never writes to Appwrite.
const ENDPOINT="https://sgp.cloud.appwrite.io/v1";
const PROJECT="6b320dfa00059300888a";
const DB="6b320eaf0007e1c5e91a";
const KEY=process.env.APPWRITE_API_KEY;
const ORIGIN="https://as7390028-ux.github.io";
if(!KEY) throw Error("Missing APPWRITE_API_KEY secret");
const headers={"X-Appwrite-Project":PROJECT,"X-Appwrite-Key":KEY,"X-Appwrite-Response-Format":"2.8.0"};
async function inspect(table,queries=[]){
 const u=new URL(ENDPOINT+"/tablesdb/"+DB+"/tables/"+table+"/rows");
 for(const q of queries)u.searchParams.append("queries[]",JSON.stringify(q));
 u.searchParams.append("queries[]",JSON.stringify({method:"limit",values:[3]}));
 const r=await fetch(u,{headers});
 const body=await r.json().catch(()=>({}));
 if(!r.ok){console.log(JSON.stringify({table,http:r.status,error:body.message||body.error}));return;}
 console.log(JSON.stringify({table,total:body.total,sample:body.rows||[]}));
}
async function browserProbe(){
 const u=new URL(ENDPOINT+"/tablesdb/"+DB+"/tables/competitions/rows");
 u.searchParams.append("queries[]",JSON.stringify({method:"equal",attribute:"season",values:["2026/2027"]}));
 u.searchParams.append("queries[]",JSON.stringify({method:"limit",values:[2]}));
 const r=await fetch(u,{headers:{"Origin":ORIGIN,"X-Appwrite-Project":PROJECT,"X-Appwrite-Response-Format":"2.8.0"}});
 const body=await r.json().catch(()=>({}));
 console.log(JSON.stringify({check:"anonymous_browser_request",origin:ORIGIN,http:r.status,allowOrigin:r.headers.get("access-control-allow-origin"),allowHeaders:r.headers.get("access-control-allow-headers"),total:body.total,error:body.message||body.error||null}));
}
await browserProbe();
for(const table of ["competitions","teams","matches","standings","team_season_stats","team_match_stats"]) await inspect(table);
for(const table of ["competitions","matches","team_season_stats"]) await inspect(table,[{method:"equal",attribute:"season",values:["2026/2027"]}]);
