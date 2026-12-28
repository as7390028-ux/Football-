const ENDPOINT="https://sgp.cloud.appwrite.io/v1";
const PROJECT="6b320dfa00059300888a";
const DB="6b320eaf0007e1c5e91a";
const KEY=process.env.APPWRITE_API_KEY;
if(!KEY) throw Error("Missing APPWRITE_API_KEY secret");
const headers={"X-Appwrite-Project":PROJECT,"X-Appwrite-Key":KEY,"X-Appwrite-Response-Format":"2.8.0"};
async function inspect(table,queries=[]){
 const u=new URL(ENDPOINT+"/tablesdb/"+DB+"/tables/"+table+"/rows");
 for(const q of queries)u.searchParams.append("queries[]",JSON.stringify(q));
 u.searchParams.append("queries[]",JSON.stringify({method:"limit",values:[3]}));
 const r=await fetch(u,{headers});
 const body=await r.json().catch(()=>({}));
 if(!r.ok){console.log(JSON.stringify({table,http:r.status,error:body.message||body.error}));return;}
 const sample=(body.rows||[]).map(x=>Object.fromEntries(Object.entries(x).filter(([k])=>!k.startsWith("$"))));
 console.log(JSON.stringify({table,total:body.total,sample}));
}
for(const table of ["competitions","teams","matches","standings","team_season_stats","team_match_stats"]){
 await inspect(table);
}
for(const table of ["competitions","matches","team_season_stats"]){
 await inspect(table,[{method:"equal",attribute:"season",values:["2026/2027"]}]);
}
