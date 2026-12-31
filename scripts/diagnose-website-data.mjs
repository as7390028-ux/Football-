// Read-only diagnostics: never writes to Appwrite or PitchAPI.
const ENDPOINT="https://sgp.cloud.appwrite.io/v1";
const PROJECT="6b320dfa00059300888a";
const DB="6b320eaf0007e1c5e91a";
const KEY=process.env.APPWRITE_API_KEY;
const ORIGIN="https://as7390028-ux.github.io";
if(!KEY) throw Error("Missing APPWRITE_API_KEY secret");
const headers={"X-Appwrite-Project":PROJECT,"X-Appwrite-Key":KEY,"X-Appwrite-Response-Format":"2.8.0"};
const EXPECTED_TABLES=["competitions","teams","matches","standings","team_season_stats","team_match_stats","model_runs","sync_runs"];
async function get(path,extraHeaders=headers){
 const response=await fetch(ENDPOINT+path,{headers:extraHeaders});
 const body=await response.json().catch(()=>({}));
 return {response,body};
}
async function inspectTable(table){
 const base="/tablesdb/"+DB+"/tables/"+encodeURIComponent(table);
 const [tableResult,columnResult,rowResult]=await Promise.all([
  get(base),get(base+"/columns"),get(base+"/rows?queries[]="+encodeURIComponent(JSON.stringify({method:"limit",values:[1]})))
 ]);
 const {response:tr,body:tb}=tableResult;
 const {response:cr,body:cb}=columnResult;
 const {response:rr,body:rb}=rowResult;
 console.log(JSON.stringify({
  check:"appwrite_schema",
  table,
  tableHttp:tr.status,
  tableName:tb.name||null,
  columnsHttp:cr.status,
  columns:Array.isArray(cb.columns)?cb.columns.map(c=>({
   key:c.key,type:c.type,size:c.size??null,required:c.required??null,
   array:c.array??null,default:c.default??null,
   status:c.status??null
  })):null,
  rowReadHttp:rr.status,
  total:rb.total??null,
  error:tb.message||cb.message||rb.message||null
 }));
}
async function listTables(){
 const {response,body}=await get("/tablesdb/"+DB+"/tables?queries[]="+encodeURIComponent(JSON.stringify({method:"limit",values:[100]})));
 if(!response.ok){
  console.log(JSON.stringify({check:"appwrite_table_catalogue",http:response.status,error:body.message||body.error||null}));
  return EXPECTED_TABLES;
 }
 const found=(body.tables||[]).map(t=>t.$id||t.tableId).filter(Boolean);
 console.log(JSON.stringify({check:"appwrite_table_catalogue",http:response.status,total:body.total??found.length,tables:found}));
 return [...new Set([...found,...EXPECTED_TABLES])];
}
async function browserProbe(table){
 const u=new URL(ENDPOINT+"/tablesdb/"+DB+"/tables/"+table+"/rows");
 if(["competitions","teams","matches","team_season_stats"].includes(table))
  u.searchParams.append("queries[]",JSON.stringify({method:"equal",attribute:"season",values:["2026/2027"]}));
 u.searchParams.append("queries[]",JSON.stringify({method:"limit",values:[1]}));
 const r=await fetch(u,{headers:{"Origin":ORIGIN,"X-Appwrite-Project":PROJECT,"X-Appwrite-Response-Format":"2.8.0"}});
 const body=await r.json().catch(()=>({}));
 console.log(JSON.stringify({check:"anonymous_browser_request",table,origin:ORIGIN,http:r.status,allowOrigin:r.headers.get("access-control-allow-origin"),total:body.total??null,error:body.message||body.error||null}));
}
const tables=await listTables();
for(const table of tables) await inspectTable(table);
for(const table of ["competitions","teams","matches","standings","team_season_stats","team_match_stats"]) await browserProbe(table);
console.log("Read-only Appwrite schema and access audit complete. No rows or permissions were changed.");
