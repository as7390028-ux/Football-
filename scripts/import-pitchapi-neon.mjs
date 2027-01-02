import pg from "pg";
const {Pool}=pg;
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:2});
const KEY=process.env.PITCHAPI_API_KEY;
const SEASON=process.env.FOOTBALL_SEASON||"2026/2027";
const BASE="https://api.pitchapi.dev/v1";
if(!KEY) throw Error("Missing PITCHAPI_API_KEY secret");
const targets=[
["premier-league",["Premier League"],["GB","ENG","UK"]],
["la-liga",["LaLiga","La Liga"],["ES","ESP"]],
["bundesliga",["Bundesliga"],["DE","DEU","GER"]],
["serie-a",["Serie A"],["IT","ITA"]],
["ligue-1",["Ligue 1"],["FR","FRA"]],
["champions-league",["UEFA Champions League","Champions League"],["UEFA","EU"]],
["europa-league",["UEFA Europa League","Europa League"],["UEFA","EU"]],
["conference-league",["UEFA Conference League","Conference League"],["UEFA","EU"]],
["super-lig",["Süper Lig","Super Lig","Turkish Süper Lig"],["TR","TUR"]],
["eredivisie",["Eredivisie"],["NL","NED","NLD"]],
["saudi-pro-league",["Saudi Pro League","Saudi Professional League"],["SA","KSA","SAU"]]
];
const norm=s=>String(s??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let calls=0;
async function api(path){
 for(let attempt=0;attempt<5;attempt++){
  let r;try{r=await fetch(BASE+path,{headers:{"X-API-KEY":KEY}})}catch(e){if(attempt===4)throw e;await sleep(1000*2**attempt);continue}
  const data=await r.json().catch(()=>({}));
  if(r.ok){calls++;const left=Number(r.headers.get("x-quota-remaining"));if(Number.isFinite(left)&&left<250)throw Error("PitchAPI safety stop: fewer than 250 requests remain");return data}
  if((r.status===429||r.status>=500)&&attempt<4){await sleep(Math.max(Number(r.headers.get("retry-after")||0)*1000,1000*2**attempt));continue}
  throw Error("PitchAPI "+r.status+": "+(data?.message||data?.error?.message||path));
 }
}
async function save(table,id,row){await pool.query("INSERT INTO "+table+"(id,row_data,updated_at) VALUES($1,$2,now()) ON CONFLICT(id) DO UPDATE SET row_data=EXCLUDED.row_data,updated_at=now()",[String(id),row])}
const num=v=>{if(v===null||v===undefined||v==="")return null;const n=Number(String(v).replace(/,/g,""));return Number.isFinite(n)?n:null};
function stats(payload){
 const data=payload?.data??payload;
 const periods=data?.periods||[];
 const p=periods.find(x=>["fulltime","fullmatch","match","total","all"].includes(norm(x.period)))||periods[periods.length-1];
 if(!p)return null;
 const items=(p.groups||[]).flatMap(g=>(g.items||[]).map(i=>({...i,_group:g.group_name||g.name||""})));
 const get=(side,re)=>{const x=items.find(i=>re.test(norm(i.key))||re.test(norm(i.title)));return x?num(x[side]):null};
 const exact=(side)=>{const x=items.find(i=>/expectedgoals|xg/.test(norm(i._group))&&(/expectedgoals|^xg$/.test(norm(i.key))||/expectedgoals|^xg$/.test(norm(i.title))));return x?num(x[side]):null};
 return {home:{xg:exact("home"),shots:get("home",/totalshots|^shots$/),shots_on_target:get("home",/shotsontarget|ontarget/),possession:get("home",/possession/)},away:{xg:exact("away"),shots:get("away",/totalshots|^shots$/),shots_on_target:get("away",/shotsontarget|ontarget/),possession:get("away",/possession/)}};
}
async function main(){
 await pool.query(`CREATE TABLE IF NOT EXISTS competitions(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS teams(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS matches(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS team_match_stats(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS standings(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS team_season_stats(id text primary key,row_data jsonb not null,updated_at timestamptz);
 CREATE TABLE IF NOT EXISTS sync_runs(id bigserial primary key,started_at timestamptz default now(),finished_at timestamptz,status text,records_written integer default 0,error_summary text)`);
 const run=(await pool.query("INSERT INTO sync_runs(status) VALUES('running') RETURNING id")).rows[0].id;
 let written=0;
 try{
  const existingStats=new Set((await pool.query("SELECT id FROM team_match_stats")).rows.map(r=>String(r.id)));
  const cat=(await api("/leagues")).data?.leagues||[];
  for(const [code,names,countries] of targets){
   const matchesName=cat.filter(l=>names.map(norm).includes(norm(l.name)));
   const league=matchesName.find(l=>countries.includes(String(l.country_code||"").toUpperCase()))||(matchesName.length===1?matchesName[0]:null);
   if(!league){console.log("Skip ambiguous/missing league "+code);continue}
   const season=(league.seasons||[]).find(s=>s===SEASON)||(league.seasons||[]).find(s=>String(s).startsWith(SEASON.slice(0,4)));
   if(!season){console.log("Skip season missing "+league.name);continue}
   const competition={provider_id:league.id,name:league.name,country:league.country_code||null,code,season,active:true};
   await save("competitions",league.id,competition);written++;
   const data=(await api("/leagues/"+encodeURIComponent(league.id)+"/matches?season="+encodeURIComponent(season)+"&status=all")).data?.matches||[];
   const seen=new Map();
   for(const m of data){if(!m.home_team?.id||!m.away_team?.id)continue;const old=seen.get(String(m.id));if(!old||((Number.isInteger(m.score_home)&&Number.isInteger(m.score_away))?1:0)>((Number.isInteger(old.score_home)&&Number.isInteger(old.score_away))?1:0))seen.set(String(m.id),m)}
   // Keep each provider match ID independently; never delete historical rows.
   const fixtures=[...seen.values()];
   console.log(league.name+": "+fixtures.length+" provider match IDs; refreshing upcoming and recent completed matches");
   const table=new Map();
   const cutoff=Date.now()-48*60*60*1000;
   const now=Date.now();
   for(const m of fixtures){
    const status=norm(m.status);
    const kickoffValue=m.time_utc||(m.date?m.date+"T00:00:00Z":null);
    const kickoffMs=kickoffValue?Date.parse(kickoffValue):NaN;
    const completed=(status==="finished"||status==="fulltime"||status==="after extra time"||status==="after penalties")&&Number.isInteger(m.score_home)&&Number.isInteger(m.score_away);
    const upcoming=(status==="not started"||status==="upcoming"||status==="scheduled")&&Number.isFinite(kickoffMs)&&kickoffMs>=now&&m.score_home==null&&m.score_away==null;
    const recentCompleted=completed&&Number.isFinite(kickoffMs)&&kickoffMs>=cutoff&&kickoffMs<=now+6*60*60*1000;
    if(!upcoming&&!recentCompleted) continue;
    for(const t of [m.home_team,m.away_team]){const id=code+"_"+t.id;await save("teams",id,{provider_id:t.id,name:t.name,short_name:t.short_name||t.name,competition_id:String(league.id),season});written++}
    const kickoff=m.time_utc|| (m.date?m.date+"T00:00:00Z":null);if(!kickoff)continue;
    const matchRow={provider_id:m.id,competition_id:String(league.id),season,home_team_id:code+"_"+m.home_team.id,away_team_id:code+"_"+m.away_team.id,kickoff_at:new Date(kickoff).toISOString(),status:m.status||"unknown",home_score:Number.isInteger(m.score_home)?m.score_home:null,away_score:Number.isInteger(m.score_away)?m.score_away:null};
    await save("matches",m.id,matchRow);written++;
    const statHomeId=String(m.id)+"_home",statAwayId=String(m.id)+"_away";
    if(recentCompleted&&(!existingStats.has(statHomeId)||!existingStats.has(statAwayId))){
     await sleep(120);
     try{
      const statPayload=await api("/matches/"+encodeURIComponent(m.id)+"/stats");
      const parsed=stats(statPayload);
      for(const side of ["home","away"]){
       const statRow={match_id:String(m.id),competition_id:String(league.id),season,side,team_id:side==="home"?matchRow.home_team_id:matchRow.away_team_id,xg:parsed?.[side]?.xg??null,shots:parsed?.[side]?.shots??null,shots_on_target:parsed?.[side]?.shots_on_target??null,possession:parsed?.[side]?.possession??null,provider_stats:statPayload?.data??statPayload};
       const statId=String(m.id)+"_"+side;
       await save("team_match_stats",statId,statRow);existingStats.add(statId);written++;
      }
     }catch(err){
      if(!String(err.message).includes("PitchAPI 404"))throw err;
      console.log("Team stats unavailable for "+m.id);
     }
    }
    if(Number.isInteger(m.score_home)&&Number.isInteger(m.score_away)){
     for(const [t,gf,ga,venue] of [[m.home_team,m.score_home,m.score_away,"home"],[m.away_team,m.score_away,m.score_home,"away"]]){
      const s=table.get(t.id)||{played:0,won:0,drawn:0,lost:0,gf:0,ga:0,points:0,homePlayed:0,homeGF:0,homeGA:0,awayPlayed:0,awayGF:0,awayGA:0};
      s.played++;s.gf+=gf;s.ga+=ga;if(gf>ga){s.won++;s.points+=3}else if(gf===ga){s.drawn++;s.points++}else s.lost++;
      if(venue==="home"){s.homePlayed++;s.homeGF+=gf;s.homeGA+=ga}else{s.awayPlayed++;s.awayGF+=gf;s.awayGA+=ga}table.set(t.id,s);
     }
    }
   }
   // Rebuild standings from every completed match already stored for this competition.
   table.clear();
   const storedMatches=await pool.query("SELECT row_data FROM matches WHERE row_data->>'competition_id'=$1",[String(league.id)]);
   for(const record of storedMatches.rows){
    const match=record.row_data;
    if(!Number.isInteger(match.home_score)||!Number.isInteger(match.away_score)||!match.home_team_id||!match.away_team_id) continue;
    const homeId=String(match.home_team_id).startsWith(code+"_")?String(match.home_team_id).slice(code.length+1):String(match.home_team_id);
    const awayId=String(match.away_team_id).startsWith(code+"_")?String(match.away_team_id).slice(code.length+1):String(match.away_team_id);
    for(const [tid,gf,ga,venue] of [[homeId,match.home_score,match.away_score,"home"],[awayId,match.away_score,match.home_score,"away"]]){
     const s=table.get(tid)||{played:0,won:0,drawn:0,lost:0,gf:0,ga:0,points:0,homePlayed:0,homeGF:0,homeGA:0,awayPlayed:0,awayGF:0,awayGA:0};
     s.played++;s.gf+=gf;s.ga+=ga;if(gf>ga){s.won++;s.points+=3}else if(gf===ga){s.drawn++;s.points++}else s.lost++;
     if(venue==="home"){s.homePlayed++;s.homeGF+=gf;s.homeGA+=ga}else{s.awayPlayed++;s.awayGF+=gf;s.awayGA+=ga}
     table.set(tid,s);
    }
   }
   console.log(league.name+": standings rebuilt from "+storedMatches.rows.length+" stored matches");
   for(const [tid,s] of table){
    const teamId=code+"_"+tid;const row={competition_id:String(league.id),team_id:teamId,played:s.played,won:s.won,drawn:s.drawn,lost:s.lost,goals_for:s.gf,goals_against:s.ga,goal_difference:s.gf-s.ga,points:s.points,updated_at:new Date().toISOString()};
    await save("standings",code+"_"+tid,row);written++;
    await save("team_season_stats",code+"_"+tid+"_"+season.replace(/[^a-z0-9]/gi,""),{competition_id:String(league.id),team_id:teamId,season,home_played:s.homePlayed,home_goals_for:s.homeGF,home_goals_against:s.homeGA,away_played:s.awayPlayed,away_goals_for:s.awayGF,away_goals_against:s.awayGA,home_xg:null,away_xg:null,home_xga:null,away_xga:null,updated_at:new Date().toISOString()});written++;
   }
   console.log(league.name+": "+fixtures.length+" unique fixtures, "+table.size+" teams");
  }
  await pool.query("UPDATE sync_runs SET status='success',finished_at=now(),records_written=$2 WHERE id=$1",[run,written]);
  console.log(JSON.stringify({status:"success",records_written:written,api_requests:calls}));
 }catch(e){await pool.query("UPDATE sync_runs SET status='failed',finished_at=now(),records_written=$2,error_summary=$3 WHERE id=$1",[run,written,String(e.message).slice(0,1000)]);throw e}
}
main().finally(()=>pool.end()).catch(e=>{console.error(e);process.exitCode=1});
