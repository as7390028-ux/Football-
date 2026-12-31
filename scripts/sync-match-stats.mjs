const ENDPOINT=(process.env.APPWRITE_ENDPOINT||"https://sgp.cloud.appwrite.io/v1").replace(/\/$/,"");
const PROJECT=process.env.APPWRITE_PROJECT_ID||"6b320dfa00059300888a";
const DB=encodeURIComponent(process.env.APPWRITE_DATABASE_ID||"6b320eaf0007e1c5e91a");
const AK=process.env.APPWRITE_API_KEY, PK=process.env.PITCHAPI_API_KEY;
const SEASON=process.env.FOOTBALL_SEASON||"2026/2027";
const COMP=process.env.COMPETITION_KEY||"all";
const DAYS=Math.max(0,Number(process.env.DAYS_BACK||0));
const MAX=Math.max(1,Number(process.env.MAX_MATCHES||4000));
const FORCE_REFRESH=String(process.env.FORCE_REFRESH||"false").toLowerCase()==="true";
if(!AK||!PK) throw Error("Missing Appwrite or PitchAPI GitHub Actions secret.");
const ah={"Content-Type":"application/json","X-Appwrite-Project":PROJECT,"X-Appwrite-Key":AK,"X-Appwrite-Response-Format":"2.8.0"};
const ph={"X-API-KEY":PK};
const tp=t=>"/tablesdb/"+DB+"/tables/"+t;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function req(url,headers,options={},label="request"){
 let n=0;
 while(true){
  let r;
  try{
   r=await fetch(url,{...options,headers:{...headers,...(options.headers||{})}});
  }catch(cause){
   if(n<5){
    const delay=1000*2**n;
    console.warn(label+": network error; retry "+(n+1)+"/5 in "+delay+"ms: "+(cause?.message||String(cause)));
    await wait(delay);n++;continue;
   }
   const e=Error(label+" network error after 6 attempts: "+(cause?.message||String(cause)));
   e.code="NETWORK_ERROR";e.cause=cause;throw e;
  }
  const body=await r.json().catch(()=>({}));
  if(r.ok) return {body,headers:r.headers};
  if((r.status===429||r.status>=500)&&n<5){await wait(Math.max(Number(r.headers.get("retry-after")||0)*1000,1000*2**n));n++;continue;}
  const e=Error(body?.error?.message||body?.message||label+" HTTP "+r.status);e.status=r.status;e.code=body?.error?.code;throw e;
 }
}
async function aw(path,options={},label="Appwrite"){return (await req(ENDPOINT+path,ah,options,label)).body;}
async function pitch(path){
 const r=await req("https://api.pitchapi.dev/v1"+path,ph,{},"PitchAPI");
 const quotaHeader=r.headers.get("x-quota-remaining");
 const remaining=quotaHeader===null?null:Number(quotaHeader);
 if(remaining!==null&&Number.isFinite(remaining)&&remaining<250) throw Error("Quota safety stop: only "+remaining+" PitchAPI requests remain.");
 return r.body;
}
async function upsert(table,id,data){
 const path=tp(table)+"/rows/"+encodeURIComponent(id);
 try{await aw(tp(table)+"/rows",{method:"POST",body:JSON.stringify({rowId:id,data,permissions:[]})},"Create "+table);}
 catch(e){if(e.status!==409)throw e;await aw(path,{method:"PUT",body:JSON.stringify({data})},"Update "+table);}
}
const q=(attribute,value)=>JSON.stringify({method:"equal",attribute,values:[value]});
async function list(table,queries=[]){
 const rows=[];let offset=0;
 while(true){
  const u=new URL(ENDPOINT+tp(table)+"/rows");
  queries.forEach(x=>u.searchParams.append("queries[]",x));
  u.searchParams.append("queries[]",JSON.stringify({method:"limit",values:[100]}));
  u.searchParams.append("queries[]",JSON.stringify({method:"offset",values:[offset]}));
  const basePath=new URL(ENDPOINT).pathname;
  const page=await aw(u.pathname.slice(basePath.length)+u.search,{},"List "+table);const batch=page.rows||[];rows.push(...batch);
  if(batch.length===0||batch.length<100)break;
  offset+=batch.length;
 }
 return rows;
}
const norm=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"");
const number=v=>{if(v===null||v===undefined||v==="")return null;const m=String(v).replace(/,/g,"").match(/-?\d+(?:\.\d+)?/);return m?Number(m[0]):null;};
function fullPeriod(periods){
 return periods.find(p=>["fulltime","fullmatch","match","total","all"].includes(norm(p.period)))||
 periods.find(p=>!/firsthalf|secondhalf|extratime|penalties/.test(norm(p.period)))||null;
}
function xg(groups,side){
 const g=groups.find(x=>/expectedgoals|xg/.test(norm(x.group_name)));if(!g)return null;
 const items=g.items||[];
 // Use one explicit total xG metric only. Never add every item in an xG group:
 // providers may include xGOT, penalties, or other breakdowns in the same group.
 const isExactXg=i=>{
  const key=norm(i.key),title=norm(i.title);
  return ["xg","expectedgoals","totalxg","totalexpectedgoals"].includes(key)||
         ["xg","expectedgoals","totalxg","totalexpectedgoals"].includes(title);
 };
 const exact=items.find(isExactXg);
 if(exact)return number(exact[side]);
 const totals=items.filter(i=>/total|overall/.test(norm(i.key)+" "+norm(i.title)));
 if(totals.length===1)return number(totals[0][side]);
 // A single unambiguous item is safe; multiple unlabelled values are not.
 if(items.length===1)return number(items[0][side]);
 return null;
}
function metric(items,side,regexes){
 const i=items.find(v=>regexes.some(re=>re.test(norm(v.key))||re.test(norm(v.title))));
 return i?number(i[side]):null;
}
function parse(data){
 const p=fullPeriod(data?.periods||[]);if(!p)return null;
 const groups=p.groups||[],items=groups.flatMap(g=>g.items||[]);
 const side=s=>({
  xg:xg(groups,s),
  shots:(()=>{const v=metric(items,s,[/totalshots/,/^shots$/]);return v===null?null:Math.round(v)})(),
  shots_on_target:(()=>{const v=metric(items,s,[/shotsontarget/,/ontarget/]);return v===null?null:Math.round(v)})(),
  possession:metric(items,s,[/possession/])
 });
 return {home:side("home"),away:side("away")};
}
const finished=s=>["finished","complete","completed","fulltime","ft","ended"].includes(norm(s));
async function setPublic(table){
 await aw(tp(table),{method:"PUT",body:JSON.stringify({name:table,permissions:['read("any")'],rowSecurity:false})},"Set public read "+table);
}
async function syncCompetition(compId,existingByKey){
 const matches=await list("matches",[q("competition_id",compId),q("season",SEASON)]);
 const cutoff=DAYS?Date.now()-DAYS*86400000:0;
 const eligible=matches.filter(m=>finished(m.status)&&m.provider_id&&(!cutoff||new Date(m.kickoff_at).getTime()>=cutoff))
  .sort((a,b)=>new Date(a.kickoff_at)-new Date(b.kickoff_at)).slice(0,MAX);
 console.log(compId+": "+matches.length+" fixtures; "+eligible.length+" completed matches selected.");
 const agg=new Map(),tot={processed:0,created:0,updated:0,unavailable:0,checkpoint_skipped:0};
 for(const m of eligible){
  if(!FORCE_REFRESH&&DAYS===0&&m.home_team_id&&m.away_team_id&&existingByKey.has(String(m.provider_id)+"|"+String(m.home_team_id))&&existingByKey.has(String(m.provider_id)+"|"+String(m.away_team_id))){
   for(const teamId of [m.home_team_id,m.away_team_id]){
    const saved=existingByKey.get(String(m.provider_id)+"|"+String(teamId));
    const key=String(teamId)+"|"+saved.venue,a=agg.get(key)||{team:teamId,venue:saved.venue,xg:0,xga:0,nxg:0,nxga:0};
    if(saved.xg!==null&&saved.xg!==undefined){a.xg+=Number(saved.xg);a.nxg++;}
    if(saved.xga!==null&&saved.xga!==undefined){a.xga+=Number(saved.xga);a.nxga++;}
    agg.set(key,a);
   }
   tot.processed++;tot.checkpoint_skipped++;
   if(tot.processed%100===0)console.log(compId+": "+tot.processed+"/"+eligible.length+" processed (including checkpoint skips)");
   continue;
  }
  try{
   const response=await pitch("/matches/"+encodeURIComponent(m.provider_id)+"/stats");
   const s=parse(response.data);
   if(!s){tot.unavailable++;continue;}
   for(const side of [
    {venue:"home",team:m.home_team_id,gf:m.home_score,ga:m.away_score,v:s.home,opp:s.away},
    {venue:"away",team:m.away_team_id,gf:m.away_score,ga:m.home_score,v:s.away,opp:s.home}
   ]){
    if(!side.team)continue;
    const id=m.provider_id+"_"+side.team;
    const row={match_id:m.provider_id,team_id:side.team,venue:side.venue,
     goals_for:Number.isInteger(side.gf)?side.gf:null,goals_against:Number.isInteger(side.ga)?side.ga:null,
     xg:side.v.xg,xga:side.opp.xg,shots:side.v.shots,shots_on_target:side.v.shots_on_target,
     possession:side.v.possession,updated_at:new Date().toISOString()};
    const path=tp("team_match_stats")+"/rows/"+encodeURIComponent(id);
    let created=true;
    try{await aw(tp("team_match_stats")+"/rows",{method:"POST",body:JSON.stringify({rowId:id,data:row,permissions:[]})},"Create team match stats");}
    catch(e){if(e.status!==409)throw e;created=false;await aw(path,{method:"PUT",body:JSON.stringify({data:row})},"Update team match stats");}
    tot[created?"created":"updated"]++;
    existingByKey.set(String(m.provider_id)+"|"+String(side.team),row);
    const key=side.team+"|"+side.venue, a=agg.get(key)||{team:side.team,venue:side.venue,xg:0,xga:0,nxg:0,nxga:0};
    if(side.v.xg!==null){a.xg+=side.v.xg;a.nxg++;}
    if(side.opp.xg!==null){a.xga+=side.opp.xg;a.nxga++;}
    agg.set(key,a);
   }
   tot.processed++;if(tot.processed%25===0)console.log(compId+": "+tot.processed+"/"+eligible.length+" processed");
  }catch(e){
   if(e.status===404&&["ANALYTICS_UNAVAILABLE","RESOURCE_NOT_FOUND"].includes(e.code)){tot.unavailable++;console.log(m.provider_id+": analytics unavailable");continue;}
   throw Error(m.provider_id+": "+e.message);
  }
 }
 {
  // Rebuild season xG from the persisted match-level rows, not only this run's
  // in-memory API responses. This keeps aggregates complete across retries,
  // unavailable provider responses, and checkpoint skips.
  const seasonMatchIds=new Set(matches.map(m=>String(m.provider_id)));
  const storedRows=await list("team_match_stats");
  const totals=new Map();
  for(const row of storedRows){
   if(!seasonMatchIds.has(String(row.match_id))||!row.team_id||!["home","away"].includes(row.venue))continue;
   const key=String(row.team_id)+"|"+row.venue;
   const total=totals.get(key)||{xg:0,xga:0,nxg:0,nxga:0};
   if(row.xg!==null&&row.xg!==undefined&&row.xg!==""){total.xg+=Number(row.xg);total.nxg++;}
   if(row.xga!==null&&row.xga!==undefined&&row.xga!==""){total.xga+=Number(row.xga);total.nxga++;}
   totals.set(key,total);
  }
  const seasons=await list("team_season_stats",[q("competition_id",compId),q("season",SEASON)]);
  const teamIds=new Set([...matches.map(m=>String(m.home_team_id||"")),...matches.map(m=>String(m.away_team_id||""))].filter(Boolean));
  const byTeam=new Map(seasons.map(r=>[String(r.team_id),r]));
  for(const team of teamIds){
   const saved=byTeam.get(team);if(!saved)continue;
   const h=totals.get(team+"|home"),a=totals.get(team+"|away");
   await aw(tp("team_season_stats")+"/rows/"+encodeURIComponent(saved.$id),{method:"PUT",body:JSON.stringify({data:{
    home_xg:h?.nxg?Number(h.xg.toFixed(3)):null,away_xg:a?.nxg?Number(a.xg.toFixed(3)):null,
    home_xga:h?.nxga?Number(h.xga.toFixed(3)):null,away_xga:a?.nxga?Number(a.xga.toFixed(3)):null,
    updated_at:new Date().toISOString()
   }})},"Rebuild season xG from match rows");
  }
  console.log(compId+": rebuilt team-season xG from "+storedRows.filter(r=>seasonMatchIds.has(String(r.match_id))).length+" stored match-stat rows.");
 }
 console.log(compId+" stats: "+JSON.stringify(tot));return tot;
}
async function main(){
 const comps=await list("competitions",[q("season",SEASON)]);
 const selected=comps.filter(c=>COMP==="all"||c.code===COMP);
 if(!selected.length)throw Error("No competition found for "+COMP+" / "+SEASON);
 console.log("Starting match stats sync: "+selected.length+" competitions; days_back="+(DAYS||"all")+"; force_refresh="+FORCE_REFRESH+".");
 const existingRows=await list("team_match_stats");
 const existingByKey=new Map(existingRows.map(r=>[String(r.match_id)+"|"+String(r.team_id),r]));
 console.log("Loaded "+existingByKey.size+" existing match/team rows for checkpoint resume.");
 for(const c of selected)await syncCompetition(c.provider_id,existingByKey);
 await setPublic("team_match_stats");
 console.log("Match statistics sync complete.");
}
main().catch(e=>{console.error(e.message);if(e.status)console.error("HTTP "+e.status);if(e.code)console.error(e.code);process.exitCode=1;});
