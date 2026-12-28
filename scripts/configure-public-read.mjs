const ENDPOINT=(process.env.APPWRITE_ENDPOINT||"https://sgp.cloud.appwrite.io/v1").replace(/\/$/,"");
const PROJECT=process.env.APPWRITE_PROJECT_ID||"6b320dfa00059300888a";
const DB=encodeURIComponent(process.env.APPWRITE_DATABASE_ID||"6b320eaf0007e1c5e91a");
const KEY=process.env.APPWRITE_API_KEY;
if(!KEY) throw new Error("Missing APPWRITE_API_KEY GitHub Actions secret.");
const tables=["competitions","teams","matches","standings","team_season_stats","team_match_stats"];
for(const table of tables){
 const url=ENDPOINT+"/tablesdb/"+DB+"/tables/"+encodeURIComponent(table);
 const response=await fetch(url,{
  method:"PUT",
  headers:{
   "Content-Type":"application/json",
   "X-Appwrite-Project":PROJECT,
   "X-Appwrite-Key":KEY,
   "X-Appwrite-Response-Format":"2.8.0"
  },
  body:JSON.stringify({name:table,permissions:['read("any")'],rowSecurity:false})
 });
 const body=await response.json().catch(()=>({}));
 if(!response.ok) throw new Error(table+" permission update failed ("+response.status+"): "+(body.message||body.error?.message||"Unknown Appwrite error"));
 console.log(table+": public read enabled");
}
console.log("Public read permissions configured for all six website tables.");
