"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Row = Record<string, any> & { $id: string };
type Tab = "overview" | "leagues" | "league-stats" | "teams" | "fixtures" | "poisson" | "dixon-coles" | "xg" | "elo" | "manual";
const SEASON = "2026/2027";
const LEAGUES = ["Premier League","La Liga","Bundesliga","Serie A","Ligue 1","UEFA Champions League","UEFA Europa League","UEFA Conference League","Turkish Süper Lig","Eredivisie","Saudi Pro League"];
const query = (method: string, attribute: string, values: unknown[]) => JSON.stringify({ method, attribute, values });
const n = (v: unknown) => Number.isFinite(Number(v)) ? Number(v) : 0;
const fmt = (v: unknown) => v === null || v === undefined || v === "" ? "—" : String(v);
const escDate = (v: unknown) => v ? new Date(String(v)).toLocaleString() : "—";
function dedupeFixtureRows(rows: Row[]): Row[] {
  const quality = (m: Row) => {
    const scored = m.home_score !== null && m.home_score !== undefined && m.away_score !== null && m.away_score !== undefined;
    const finished = /finished|complete|full time|ft/i.test(String(m.status || ""));
    return (finished ? 4 : 0) + (scored ? 2 : 0);
  };
  const sorted = [...rows].sort((a,b) => quality(b)-quality(a) || new Date(String(a.kickoff_at||0)).getTime()-new Date(String(b.kickoff_at||0)).getTime());
  const kept: Row[] = [];
  const usedTeamDays = new Set<string>();
  const usedPairDays = new Set<string>();
  for (const row of sorted) {
    const home = String(row.home_team_id || "");
    const away = String(row.away_team_id || "");
    const timestamp = row.kickoff_at ? new Date(String(row.kickoff_at)).getTime() : NaN;
    if (!home || !away || !Number.isFinite(timestamp)) { kept.push(row); continue; }
    const day = new Date(timestamp).toISOString().slice(0,10);
    const pairDay = `${home}|${away}|${day}`;
    const homeDay = `${home}|${day}`;
    const awayDay = `${away}|${day}`;
    if (usedPairDays.has(pairDay) || usedTeamDays.has(homeDay) || usedTeamDays.has(awayDay)) continue;
    kept.push(row);
    usedPairDays.add(pairDay);
    usedTeamDays.add(homeDay);
    usedTeamDays.add(awayDay);
  }
  return kept;
}

function attachTeamIds(teamRows: Row[], statRows: Row[]): Row[] {
  return teamRows.map(team => {
    const providerId = String(team.provider_id || "");
    const stat = statRows.find(row =>
      String(row.competition_id) === String(team.competition_id) &&
      providerId !== "" &&
      String(row.team_id || "").endsWith("_" + providerId)
    );
    return { ...team, $id: stat ? String(stat.team_id) : String(team.$id || providerId) };
  });
}

async function fetchRows(table: string, queries: string[] = [], all = false): Promise<{ rows: Row[]; total: number }> {
  const response = await fetch(`/Football-/data/${encodeURIComponent(table)}.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`${table}: data snapshot unavailable (HTTP ${response.status}). Run the Neon data import/export workflow.`);
  const body = await response.json();
  const rawRows: Row[] = Array.isArray(body) ? body : Array.isArray(body.rows) ? body.rows : [];
  // Neon snapshots store provider fields, not Appwrite's former $id field.
  // Give every record a stable client-side key before joins and rendering.
  const source: Row[] = rawRows.map((row, index) => {
    const stableId = row.$id ?? row.id ?? row.provider_id ??
      (row.competition_id && row.team_id
        ? `${String(row.competition_id)}_${String(row.team_id)}`
        : `${table}_${index}`);
    return { ...row, $id: String(stableId) };
  });
  const filtered = source.filter(row => queries.every(raw => {
    try {
      const q = JSON.parse(raw);
      if (q.method === "equal") return (q.values || []).some((value: unknown) => String(row[q.attribute] ?? "") === String(value));
      return true;
    } catch { return true; }
  }));
  return { rows: all ? filtered : filtered.slice(0, 100), total: filtered.length };
}

function safeRho(home:number,away:number,rho:number) { const lower=Math.max(-0.2,-0.95/Math.max(home,away)); const upper=Math.min(0.2,0.95/Math.max(1,home*away)); return Math.max(lower,Math.min(upper,Number.isFinite(rho)?rho:0)); }
function poisson(k: number, lambda: number) { let p = Math.exp(-lambda); for (let i=1;i<=k;i++) p *= lambda/i; return p; }
function poissonCutoff(lambda:number) {
  if(lambda>20)return Math.ceil(lambda+10*Math.sqrt(lambda)+10);
  let p=Math.exp(-lambda),cdf=p,k=0;
  while(cdf<1-1e-10&&k<80){k++;p*=lambda/k;cdf+=p;}
  return k;
}
function scoreMatrix(home: number, away: number, rho = 0, dc = false) {
  if(!Number.isFinite(home)||!Number.isFinite(away)||home<=0||away<=0||!Number.isFinite(rho)) throw new Error("Expected goals and rho must be finite; expected goals must be positive.");
  const grid: number[][] = [];
  // Expand support until each Poisson marginal has negligible omitted tail mass.
  const maxGoals = Math.max(10,Math.min(120,Math.max(poissonCutoff(home),poissonCutoff(away))));
  for (let h=0;h<=maxGoals;h++) { grid[h]=[]; for(let a=0;a<=maxGoals;a++) {
    let p=poisson(h,home)*poisson(a,away);
    if(dc) { let tau=1; if(h===0&&a===0) tau=1-home*away*rho; else if(h===0&&a===1) tau=1+home*rho; else if(h===1&&a===0) tau=1+away*rho; else if(h===1&&a===1) tau=1-rho; if(!(tau>0)) throw new Error("Invalid Dixon–Coles rho: a low-score correction is not positive."); p*=tau; }
    grid[h][a]=p;
  }} return grid;
}
function probabilities(grid: number[][]) {
 let t=0,hp=0,d=0,ap=0,bt=0,o15=0,o25=0,o35=0,h05=0,h15=0,h3=0,a05=0,a15=0,a3=0;
 grid.forEach((r,h)=>r.forEach((p,a)=>{t+=p;if(h>a)hp+=p;else if(h===a)d+=p;else ap+=p;if(h&&a)bt+=p;if(h+a>=2)o15+=p;if(h+a>=3)o25+=p;if(h+a>=4)o35+=p;if(h>=1)h05+=p;if(h>=2)h15+=p;if(h>=3)h3+=p;if(a>=1)a05+=p;if(a>=2)a15+=p;if(a>=3)a3+=p;}));
 const q=(v:number)=>t?v/t:0;
 return {home:q(hp),draw:q(d),away:q(ap),bttsYes:q(bt),bttsNo:q(t-bt),atLeastOneScores:q(t-(grid[0]?.[0]||0)),neitherScores:q(grid[0]?.[0]||0),over15:q(o15),under15:q(t-o15),over25:q(o25),under25:q(t-o25),over35:q(o35),under35:q(t-o35),home05:q(h05),home15:q(h15),home3:q(h3),away05:q(a05),away15:q(a15),away3:q(a3)};
}

function fitDixonColes(matches: Row[], leagueHome: number, leagueAway: number, halfLifeDays = 180) {
  const valid=matches.filter(m=>m.home_team_id && m.away_team_id && String(m.home_team_id)!==String(m.away_team_id) && Number.isFinite(Date.parse(String(m.kickoff_at||""))) && m.home_score!==null && m.home_score!==undefined && String(m.home_score).trim()!=="" && m.away_score!==null && m.away_score!==undefined && String(m.away_score).trim()!=="" && Number.isInteger(Number(m.home_score)) && Number.isInteger(Number(m.away_score)) && Number(m.home_score)>=0 && Number(m.away_score)>=0);
  const ids=Array.from(new Set(valid.flatMap(m=>[String(m.home_team_id),String(m.away_team_id)])));
  const index=Object.fromEntries(ids.map((id,i)=>[id,i]));
  const count=ids.length;
  if(!valid.length||!count) throw new Error("No valid training observations for Dixon–Coles fitting.");
  const latest=Math.max(...valid.map(m=>Date.parse(String(m.kickoff_at))));
  const observations=valid.map(m=>({h:index[String(m.home_team_id)],a:index[String(m.away_team_id)],hg:Number(m.home_score),ag:Number(m.away_score),weight:Math.exp(-Math.LN2*Math.max(0,(latest-Date.parse(String(m.kickoff_at)))/86400000)/halfLifeDays)})).filter(x=>Number.isInteger(x.h)&&Number.isInteger(x.a)&&x.hg>=0&&x.ag>=0);
  const weightTotal=observations.reduce((v,x)=>v+x.weight,0);
  const params=[...Array(count).fill(0),...Array(count).fill(0),Math.log(leagueAway),Math.log(leagueHome/leagueAway),0];
  const first=Array(params.length).fill(0),second=Array(params.length).fill(0);
  const beta1=.9,beta2=.999,eps=1e-8,lr=.012;
  for(let step=1;step<=1000;step++){
    let maxLambdaH=.03,maxLambdaA=.03;
    for(const x of observations){
      const minLog=Math.log(.03),maxLog=Math.log(8);
      maxLambdaH=Math.max(maxLambdaH,Math.exp(Math.max(minLog,Math.min(maxLog,params[2*count]+params[2*count+1]+params[x.h]-params[count+x.a]))));
      maxLambdaA=Math.max(maxLambdaA,Math.exp(Math.max(minLog,Math.min(maxLog,params[2*count]+params[x.a]-params[count+x.h]))));
    }
    const safeMagnitude=Math.max(maxLambdaH*maxLambdaA,maxLambdaH,maxLambdaA,1);
    const rhoLower=-Math.min(.2,.95/safeMagnitude);
    const rhoUpper=Math.min(.2,.95/Math.max(1,maxLambdaH*maxLambdaA));
    params[2*count+2]=Math.max(rhoLower,Math.min(rhoUpper,params[2*count+2]));
    const g=Array(params.length).fill(0);
    for(const x of observations){
      const ih=x.h,ia=x.a;
      const rawLogH=params[2*count]+params[2*count+1]+params[ih]-params[count+ia];
      const rawLogA=params[2*count]+params[ia]-params[count+ih];
      const minLog=Math.log(.03),maxLog=Math.log(8);
      const activeH=rawLogH>minLog&&rawLogH<maxLog?1:0;
      const activeA=rawLogA>minLog&&rawLogA<maxLog?1:0;
      const lh=Math.exp(Math.max(minLog,Math.min(maxLog,rawLogH)));
      const la=Math.exp(Math.max(minLog,Math.min(maxLog,rawLogA)));
      const r=params[2*count+2];
      let tau=1,dH=0,dA=0,dR=0;
      if(x.hg===0&&x.ag===0){tau=1-lh*la*r;dH=-lh*la*r;dA=dH;dR=-lh*la;}
      else if(x.hg===0&&x.ag===1){tau=1+lh*r;dH=lh*r;dR=lh;}
      else if(x.hg===1&&x.ag===0){tau=1+la*r;dA=la*r;dR=la;}
      else if(x.hg===1&&x.ag===1){tau=1-r;dR=-1;}
      if(!(tau>0)) throw new Error("Dixon–Coles fit reached an invalid low-score correction; fitting stopped.");
      const gh=((x.hg-lh)*activeH+(dH/tau)*activeH)*x.weight,ga=((x.ag-la)*activeA+(dA/tau)*activeA)*x.weight;
      g[2*count]+=gh+ga;g[2*count+1]+=gh;g[ih]+=gh;g[count+ia]-=gh;
      g[ia]+=ga;g[count+ih]-=ga;g[2*count+2]+=(dR/tau)*x.weight;
    }
    for(let j=0;j<g.length;j++)g[j]/=Math.max(1e-9,weightTotal);
    for(let j=0;j<2*count;j++)g[j]-=.025*params[j];
    g[2*count+1]-=.01*params[2*count+1];
    for(let j=0;j<params.length;j++){
      first[j]=beta1*first[j]+(1-beta1)*g[j];
      second[j]=beta2*second[j]+(1-beta2)*g[j]*g[j];
      const m=first[j]/(1-Math.pow(beta1,step)),v=second[j]/(1-Math.pow(beta2,step));
      params[j]+=lr*m/(Math.sqrt(v)+eps);
    }
    params[2*count+2]=Math.max(rhoLower,Math.min(rhoUpper,params[2*count+2]));
    let meanA=0,meanD=0;
    for(let j=0;j<count;j++){meanA+=params[j];meanD+=params[count+j];}
    meanA/=count;meanD/=count;
    for(let j=0;j<count;j++){params[j]-=meanA;params[count+j]-=meanD;}
    params[2*count]+=meanA-meanD;
  }
  return {attack:Object.fromEntries(ids.map((id,i)=>[id,params[i]])),defence:Object.fromEntries(ids.map((id,i)=>[id,params[count+i]])),mu:params[2*count],homeAdv:params[2*count+1],rho:params[2*count+2],observations:observations.length,halfLifeDays};
}

function calculateEloRows(matches:Row[]) {
  const games=matches.filter(m=>/finished|complete|completed|full time|ft/i.test(String(m.status||""))&&Number.isInteger(Number(m.home_score))&&Number.isInteger(Number(m.away_score))&&m.home_score!==null&&m.away_score!==null&&m.home_team_id&&m.away_team_id).sort((a,b)=>Date.parse(String(a.kickoff_at||""))-Date.parse(String(b.kickoff_at||"")));
  const ratings=new Map<string,number>(),played=new Map<string,number>();
  for(const m of games){const h=String(m.home_team_id),a=String(m.away_team_id),rh=ratings.get(h)??1500,ra=ratings.get(a)??1500;const expected=1/(1+Math.pow(10,-((rh+60)-ra)/400));const actual=Number(m.home_score)>Number(m.away_score)?1:Number(m.home_score)===Number(m.away_score)?.5:0;ratings.set(h,rh+24*(actual-expected));ratings.set(a,ra+24*((1-actual)-(1-expected)));played.set(h,(played.get(h)??0)+1);played.set(a,(played.get(a)??0)+1);}
  return [...ratings.entries()].map(([id,rating])=>({id,rating,played:played.get(id)??0})).sort((a,b)=>b.rating-a.rating);
}
const validExpectedGoals=(home:number,away:number)=>Number.isFinite(home)&&Number.isFinite(away)&&home>0&&away>0;
const pct = (v: number) => `${(v*100).toFixed(1)}%`;

export default function Home() {
  const [tab,setTab]=useState<Tab>("overview");
  const [competitions,setCompetitions]=useState<Row[]>([]);
  const [selected,setSelected]=useState("");
  const [matchesTotal,setMatchesTotal]=useState(0);
  const [standings,setStandings]=useState<Row[]>([]);
  const [teamStats,setTeamStats]=useState<Row[]>([]);
  const [teams,setTeams]=useState<Row[]>([]);
  const [allTeams,setAllTeams]=useState<Row[]>([]);
  const [allTeamStats,setAllTeamStats]=useState<Row[]>([]);
  const [teamDirectorySearch,setTeamDirectorySearch]=useState("");
  const [directoryTeamId,setDirectoryTeamId]=useState("");
  const [matches,setMatches]=useState<Row[]>([]);
  const [calculatorMatches,setCalculatorMatches]=useState<Row[]>([]);
  const [selectedMatch,setSelectedMatch]=useState<Row|null>(null);
  const matchDetailRef=useRef<HTMLDivElement|null>(null);
  const [matchStats,setMatchStats]=useState<Row[]>([]);
  const [matchStatsBusy,setMatchStatsBusy]=useState(false);
  const [matchStatsError,setMatchStatsError]=useState("");
  const competitionRequestRef=useRef(0);
  const matchRequestRef=useRef(0);
  const [status,setStatus]=useState("Loading Neon data snapshots…");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [homeTeamId,setHomeTeamId]=useState("");
  const [awayTeamId,setAwayTeamId]=useState("");
  const [inputMode,setInputMode]=useState("goals");
  const [rho,setRho]=useState("-0.08");
  const [calculatorMode,setCalculatorMode]=useState("teams");
  const [modelLeagueId,setModelLeagueId]=useState("");
  const [calculatorLeagueId,setCalculatorLeagueId]=useState("");
  const [manualHomeAttack,setManualHomeAttack]=useState("1.40");
  const [manualAwayDefence,setManualAwayDefence]=useState("1.20");
  const [manualAwayAttack,setManualAwayAttack]=useState("1.10");
  const [manualHomeDefence,setManualHomeDefence]=useState("1.30");
  const [manualLeagueHome,setManualLeagueHome]=useState("1.50");
  const [manualLeagueAway,setManualLeagueAway]=useState("1.20");
  const [matchSearch,setMatchSearch]=useState("");
  const [matchStatusFilter,setMatchStatusFilter]=useState("all");
  const [matchDateFrom,setMatchDateFrom]=useState("");
  const [matchDateTo,setMatchDateTo]=useState("");
  const [manualCompetitionId,setManualCompetitionId]=useState("");
  const [manualHomeTeamId,setManualHomeTeamId]=useState("");
  const [manualAwayTeamId,setManualAwayTeamId]=useState("");
  const [manualKickoff,setManualKickoff]=useState("");
  const [manualStatus,setManualStatus]=useState("scheduled");
  const [manualHomeScore,setManualHomeScore]=useState("");
  const [manualAwayScore,setManualAwayScore]=useState("");
  const [manualSaving,setManualSaving]=useState(false);
  const [manualMessage,setManualMessage]=useState("");

  const [tableSearch,setTableSearch]=useState("");
  const [tableSort,setTableSort]=useState("points");
  const [tableView,setTableView]=useState("all");
  const [tableMinPoints,setTableMinPoints]=useState("");
  const [tableMinGD,setTableMinGD]=useState("");
  const [backtestBusy,setBacktestBusy]=useState(false);
  const [backtestError,setBacktestError]=useState("");
  const [backtestResult,setBacktestResult]=useState<null|{tested:number;skipped:number;trainingStart:number;trainingEnd:number;accuracy:number;brier:number;logLoss:number;goalMae:number;rho:number;rhoMin:number;rhoMax:number;rhoMeanAbs:number;baselineAccuracy:number;baselineBrier:number;baselineLogLoss:number;baselineGoalMae:number;teamBaselineAccuracy:number;teamBaselineBrier:number;teamBaselineLogLoss:number;teamBaselineGoalMae:number;originalAccuracy:number;originalBrier:number;originalLogLoss:number;originalGoalMae:number;halfLifeDays:number;testFrom:string;testTo:string;calibrationBins:{lower:number;upper:number;count:number;meanConfidence:number;observedAccuracy:number}[];calibrationEce:number;baselineCalibrationBins:{lower:number;upper:number;count:number;meanConfidence:number;observedAccuracy:number}[];baselineCalibrationEce:number;teamBaselineCalibrationBins:{lower:number;upper:number;count:number;meanConfidence:number;observedAccuracy:number}[];teamBaselineCalibrationEce:number;originalCalibrationBins:{lower:number;upper:number;count:number;meanConfidence:number;observedAccuracy:number}[];originalCalibrationEce:number;ou25:{dc:{overCorrect:number;overCount:number;underCorrect:number;underCount:number;correct:number;overBrier:number;overLogLoss:number;overProbabilitySum:number};league:{overCorrect:number;overCount:number;underCorrect:number;underCount:number;correct:number;overBrier:number;overLogLoss:number;overProbabilitySum:number};team:{overCorrect:number;overCount:number;underCorrect:number;underCount:number;correct:number;overBrier:number;overLogLoss:number;overProbabilitySum:number}}}>(null);

  const teamNames=useMemo(()=>Object.fromEntries(teams.map(t=>[t.$id,t.name||t.short_name||t.$id])),[teams]);
  const teamById=useMemo(()=>Object.fromEntries(teams.map(t=>[t.$id,t])),[teams]);
  const selectedName=competitions.find(c=>c.$id===selected)?.name||"Competition";
  const modelLeagueName=competitions.find(c=>c.$id===modelLeagueId)?.name||"Select a competition";
  const modelLeagueTeamStats=useMemo(()=>allTeamStats.filter(t=>String(t.competition_id)===modelLeagueId),[allTeamStats,modelLeagueId]);
  const calculatorLeagueName=competitions.find(c=>c.$id===calculatorLeagueId)?.name||"Select a competition";
  const calculatorLeagueTeamStats=useMemo(()=>allTeamStats.filter(t=>String(t.competition_id)===calculatorLeagueId),[allTeamStats,calculatorLeagueId]);
  const calculatorLeagueAverages=useMemo(()=>{const sum=(k:string)=>calculatorLeagueTeamStats.reduce((v,x)=>v+n(x[k]),0);const hp=sum("home_played"),ap=sum("away_played"),hg=sum("home_goals_for"),ag=sum("away_goals_for");const hx=calculatorLeagueTeamStats.filter(x=>x.home_xg!=null&&x.home_xg!==""&&n(x.home_played)>0),ax=calculatorLeagueTeamStats.filter(x=>x.away_xg!=null&&x.away_xg!==""&&n(x.away_played)>0);const hxp=hx.reduce((v,x)=>v+n(x.home_played),0),axp=ax.reduce((v,x)=>v+n(x.away_played),0);return {homePlayed:hp,awayPlayed:ap,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0,homeXg:hxp?hx.reduce((v,x)=>v+n(x.home_xg),0)/hxp:0,awayXg:axp?ax.reduce((v,x)=>v+n(x.away_xg),0)/axp:0};},[calculatorLeagueTeamStats]);
  const calculatorTeamNames=useMemo(()=>Object.fromEntries(allTeams.filter(t=>String(t.competition_id)===calculatorLeagueId).map(t=>[String(t.$id),t.name||t.short_name||t.$id])),[allTeams,calculatorLeagueId]);
  const eloRows=useMemo(()=>calculateEloRows(calculatorMatches),[calculatorMatches]);
  const eloHomeRow=eloRows.find(x=>x.id===homeTeamId);
  const eloAwayRow=eloRows.find(x=>x.id===awayTeamId);
  const modelLeagueAverages=useMemo(()=>{const sum=(k:string)=>modelLeagueTeamStats.reduce((v,x)=>v+n(x[k]),0);const hp=sum("home_played"),ap=sum("away_played"),hg=sum("home_goals_for"),ag=sum("away_goals_for");return {homePlayed:hp,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0};},[modelLeagueTeamStats]);
  const allTeamNames=useMemo(()=>Object.fromEntries(allTeams.map(t=>[t.$id,t.name||t.short_name||t.$id])),[allTeams]);
  const directoryRows=useMemo<Array<Row & {team:Row}>>(()=>allTeamStats.map(s=>({...s,team:allTeams.find(t=>String(t.competition_id)===String(s.competition_id)&&String(s.team_id||"").endsWith("_"+String(t.provider_id||"")))})).filter((s):s is Row & {team:Row}=>Boolean(s.team)),[allTeamStats,allTeams]);
  const filteredDirectoryRows=useMemo(()=>{const term=teamDirectorySearch.trim().toLowerCase();return directoryRows.filter(s=>{const team=s.team;const comp=competitions.find(x=>x.$id===team?.competition_id)?.name||"";return !term||[team?.name,team?.short_name,comp].join(" ").toLowerCase().includes(term);}).sort((a,b)=>String(a.team?.name||"").localeCompare(String(b.team?.name||"")));},[directoryRows,teamDirectorySearch,competitions]);
  const directorySelected=directoryRows.find(s=>String(s.team_id)===directoryTeamId)||filteredDirectoryRows[0];
  const sortedTeamStats=useMemo(()=>[...teamStats].sort((a,b)=>String(teamNames[a.team_id]||a.team_id).localeCompare(String(teamNames[b.team_id]||b.team_id))),[teamStats,teamNames]);
  const filteredStandings=useMemo(()=>{
    const term=tableSearch.trim().toLowerCase();
    let rows=standings.filter(x=>{
      const club=String(teamNames[x.team_id]||x.team_id||"");
      const form=String(x.form||"");
      const searchable=[club,x.played,x.won,x.drawn,x.lost,x.goals_for,x.goals_against,x.goal_difference,x.points,form].join(" ").toLowerCase();
      return (!term||searchable.includes(term))&&(tableMinPoints===""||n(x.points)>=n(tableMinPoints))&&(tableMinGD===""||n(x.goal_difference)>=n(tableMinGD));
    });
    if(tableView==="top4") rows=rows.slice(0,4);
    else if(tableView==="top6") rows=rows.slice(0,6);
    else if(tableView==="topHalf") rows=rows.slice(0,Math.ceil(rows.length/2));
    else if(tableView==="bottom5") rows=rows.slice(-5);
    rows=[...rows];
    rows.sort((a,b)=>{
      if(tableSort==="name") return String(teamNames[a.team_id]||a.team_id).localeCompare(String(teamNames[b.team_id]||b.team_id));
      if(tableSort==="played") return n(b.played)-n(a.played);
      if(tableSort==="gd") return n(b.goal_difference)-n(a.goal_difference);
      if(tableSort==="gf") return n(b.goals_for)-n(a.goals_for);
      if(tableSort==="ppg") return (n(b.points)/(n(b.played)||1))-(n(a.points)/(n(a.played)||1));
      return n(b.points)-n(a.points)||n(b.goal_difference)-n(a.goal_difference)||n(b.goals_for)-n(a.goals_for);
    });
    return rows;
  },[standings,teamNames,tableSearch,tableMinPoints,tableMinGD,tableView,tableSort]);
  useEffect(()=>{const ids=calculatorLeagueTeamStats.map(x=>String(x.team_id)).filter(Boolean);if(ids.length){setHomeTeamId(p=>ids.includes(p)?p:ids[0]);setAwayTeamId(p=>ids.includes(p)?p:(ids[1]||ids[0]));}else{setHomeTeamId("");setAwayTeamId("");}},[calculatorLeagueTeamStats]);
  const leagueAverages=useMemo(()=>{const s=(k:string)=>teamStats.reduce((v,x)=>v+n(x[k]),0);const hp=s("home_played"),ap=s("away_played"),hg=s("home_goals_for"),ag=s("away_goals_for");const hx=teamStats.filter(x=>x.home_xg!=null&&x.home_xg!==""&&n(x.home_played)>0),ax=teamStats.filter(x=>x.away_xg!=null&&x.away_xg!==""&&n(x.away_played)>0);const hxp=hx.reduce((v,x)=>v+n(x.home_played),0),axp=ax.reduce((v,x)=>v+n(x.away_played),0);return {homePlayed:hp,awayPlayed:ap,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0,homeXg:hxp?hx.reduce((v,x)=>v+n(x.home_xg),0)/hxp:0,awayXg:axp?ax.reduce((v,x)=>v+n(x.away_xg),0)/axp:0};},[teamStats]);
  const homeTeam=calculatorLeagueTeamStats.find(x=>String(x.team_id)===homeTeamId),awayTeam=calculatorLeagueTeamStats.find(x=>String(x.team_id)===awayTeamId);
  const rate=(r:Row|undefined,f:string,p:string)=>!r||!n(r[p])||r[f]===null||r[f]===undefined||r[f]===""?null:n(r[f])/n(r[p]);
  // xG is optional provider data. Keep the xG option, but fall back to real goals
  // whenever this competition/team pair does not have a complete xG/xGA sample.
  const xgAvailable=Boolean(homeTeam&&awayTeam&&calculatorLeagueAverages.homeXg>0&&calculatorLeagueAverages.awayXg>0&&rate(homeTeam,"home_xg","home_played")!==null&&rate(homeTeam,"home_xga","home_played")!==null&&rate(awayTeam,"away_xg","away_played")!==null&&rate(awayTeam,"away_xga","away_played")!==null);
  const xgHomeAttack=rate(homeTeam,"home_xg","home_played"),xgHomeDefence=rate(homeTeam,"home_xga","home_played"),xgAwayAttack=rate(awayTeam,"away_xg","away_played"),xgAwayDefence=rate(awayTeam,"away_xga","away_played");
  const xgLambdaHome=xgHomeAttack!==null&&xgAwayDefence!==null&&calculatorLeagueAverages.homeXg>0?xgHomeAttack*xgAwayDefence/calculatorLeagueAverages.homeXg:0;
  const xgLambdaAway=xgAwayAttack!==null&&xgHomeDefence!==null&&calculatorLeagueAverages.awayXg>0?xgAwayAttack*xgHomeDefence/calculatorLeagueAverages.awayXg:0;
  const effectiveInputMode=inputMode==="xg"&&!xgAvailable?"goals":inputMode;
  const ha=rate(homeTeam,effectiveInputMode==="xg"?"home_xg":"home_goals_for","home_played"),hd=rate(homeTeam,effectiveInputMode==="xg"?"home_xga":"home_goals_against","home_played");
  const aa=rate(awayTeam,effectiveInputMode==="xg"?"away_xg":"away_goals_for","away_played"),ad=rate(awayTeam,effectiveInputMode==="xg"?"away_xga":"away_goals_against","away_played");
  const lh=effectiveInputMode==="xg"?calculatorLeagueAverages.homeXg:calculatorLeagueAverages.home,la=effectiveInputMode==="xg"?calculatorLeagueAverages.awayXg:calculatorLeagueAverages.away;
  const lambdaHome=ha!==null&&ad!==null&&lh>0?ha*ad/lh:0,lambdaAway=aa!==null&&hd!==null&&la>0?aa*hd/la:0;
  const manualValues=[manualHomeAttack,manualAwayDefence,manualAwayAttack,manualHomeDefence,manualLeagueHome,manualLeagueAway].map(Number);
  const manualValid=manualValues.every(v=>Number.isFinite(v)&&v>0);
  const fittedCalculator=useMemo(()=>{
    if(calculatorMode!=="teams"||effectiveInputMode!=="goals"||!calculatorLeagueId)return null;
    const now=Date.now();
    const prior=calculatorMatches.filter(m=>{const state=String(m.status||"").toLowerCase();const done=["finished","complete","completed"].some(x=>state.includes(x));const time=Date.parse(String(m.kickoff_at||""));return done&&Number.isFinite(time)&&time<now&&m.home_score!==null&&m.home_score!==undefined&&String(m.home_score).trim()!==""&&m.away_score!==null&&m.away_score!==undefined&&String(m.away_score).trim()!==""&&Number.isInteger(Number(m.home_score))&&Number.isInteger(Number(m.away_score))&&Number(m.home_score)>=0&&Number(m.away_score)>=0;});
    if(prior.length<30)return null;
    const homeGoals=prior.reduce((v,m)=>v+Number(m.home_score),0),awayGoals=prior.reduce((v,m)=>v+Number(m.away_score),0);
    const lh=homeGoals/prior.length,la=awayGoals/prior.length;if(!(lh>0&&la>0))return null;
    try{return fitDixonColes(prior,lh,la,180);}catch{return null;}
  },[calculatorMatches,calculatorMode,effectiveInputMode,calculatorLeagueId]);
  const fittedHomeLambda=fittedCalculator&&fittedCalculator.attack[homeTeamId]!==undefined&&fittedCalculator.defence[awayTeamId]!==undefined?Math.exp(fittedCalculator.mu+fittedCalculator.homeAdv+fittedCalculator.attack[homeTeamId]-fittedCalculator.defence[awayTeamId]):0;
  const fittedAwayLambda=fittedCalculator&&fittedCalculator.attack[awayTeamId]!==undefined&&fittedCalculator.defence[homeTeamId]!==undefined?Math.exp(fittedCalculator.mu+fittedCalculator.attack[awayTeamId]-fittedCalculator.defence[homeTeamId]):0;
  const modelLambdaHome=calculatorMode==="manual"?(manualValid?manualValues[0]*manualValues[1]/manualValues[4]:0):(fittedHomeLambda>0?fittedHomeLambda:lambdaHome);
  const modelLambdaAway=calculatorMode==="manual"?(manualValid?manualValues[2]*manualValues[3]/manualValues[5]:0):(fittedAwayLambda>0?fittedAwayLambda:lambdaAway);
  const calculatorRho=validExpectedGoals(modelLambdaHome,modelLambdaAway)?safeRho(modelLambdaHome,modelLambdaAway,calculatorMode==="teams"&&fittedCalculator?fittedCalculator.rho:n(rho)):n(rho);
  const validModel=calculatorMode==="manual"?(manualValid&&validExpectedGoals(modelLambdaHome,modelLambdaAway)):(Boolean(calculatorLeagueId)&&validExpectedGoals(modelLambdaHome,modelLambdaAway)&&homeTeamId!==awayTeamId&&Boolean(homeTeam)&&Boolean(awayTeam));
  const poissonSummary=validModel?probabilities(scoreMatrix(modelLambdaHome,modelLambdaAway,0,false)):null;
  const dcSummary=validModel?probabilities(scoreMatrix(modelLambdaHome,modelLambdaAway,calculatorRho,true)):null;
  const xgSummary=validModel&&xgAvailable&&validExpectedGoals(xgLambdaHome,xgLambdaAway)?probabilities(scoreMatrix(xgLambdaHome,xgLambdaAway,0,false)):null;
  const eloDrawRate=(()=>{const done=calculatorMatches.filter(m=>/^(finished|complete|completed|full time|ft)$/i.test(String(m.status||"").trim())&&m.home_score!==null&&m.away_score!==null&&Number.isInteger(Number(m.home_score))&&Number.isInteger(Number(m.away_score)));return done.length?done.filter(m=>Number(m.home_score)===Number(m.away_score)).length/done.length:0.25;})();
  const eloOutcome=(()=>{if(!eloHomeRow||!eloAwayRow)return null;const expected=1/(1+Math.pow(10,-((eloHomeRow.rating+60)-eloAwayRow.rating)/400));const draw=Math.max(0,Math.min(0.6,eloDrawRate));const home=Math.max(0,Math.min(1-draw,expected-draw/2));return {home,draw,away:1-draw-home};})();
  const dcModel=validModel?probabilities(scoreMatrix(modelLambdaHome,modelLambdaAway,calculatorRho,true)):null;
  // Original Football model: reliability-weighted attack/defence shrinkage toward league rates.
  const priorMatches=5;
  const shrink=(r:number,league:number,played:number)=>played>0?league+(played/(played+priorMatches))*(r-league):league;
  const originalLambdaHome=calculatorMode==="manual"?(manualValid?manualValues[0]*manualValues[1]/manualValues[4]:0):(ha!==null&&ad!==null&&lh>0?shrink(ha,lh,n(homeTeam?.home_played))*shrink(ad,lh,n(awayTeam?.away_played))/lh:0);
  const originalLambdaAway=calculatorMode==="manual"?(manualValid?manualValues[2]*manualValues[3]/manualValues[5]:0):(aa!==null&&hd!==null&&la>0?shrink(aa,la,n(awayTeam?.away_played))*shrink(hd,la,n(homeTeam?.home_played))/la:0);
  const originalValid=validModel&&validExpectedGoals(originalLambdaHome,originalLambdaAway);
  const originalGrid=originalValid?scoreMatrix(originalLambdaHome,originalLambdaAway,0,false):null;
  const originalSummary=originalGrid?probabilities(originalGrid):null;
  const totalGoalBands=originalGrid?Array.from({length:8},(_,total)=>originalGrid.reduce((sum,row,h)=>sum+row.reduce((v,p,a)=>v+(h+a===total?p:0),0),0)): [];

  const eloGoalGrid=validModel?scoreMatrix(originalLambdaHome,originalLambdaAway,0,false):null;
  const activeModelGrid=tab==="poisson"?(validModel?scoreMatrix(modelLambdaHome,modelLambdaAway,0,false):null):tab==="dixon-coles"?(validModel?scoreMatrix(modelLambdaHome,modelLambdaAway,calculatorRho,true):null):tab==="xg"?(xgSummary?scoreMatrix(xgLambdaHome,xgLambdaAway,0,false):null):eloGoalGrid;
  const activeOutcomeOverride=tab==="elo"&&eloOutcome?eloOutcome:undefined;
  const activeSampleCount=tab==="elo"?Math.min(eloHomeRow?.played??0,eloAwayRow?.played??0):tab==="dixon-coles"?(fittedCalculator?.observations??calculatorMatches.filter(m=>/finished|complete|completed|full time|ft/i.test(String(m.status||""))&&m.home_score!==null&&m.away_score!==null).length):Math.min(n(homeTeam?.home_played),n(awayTeam?.away_played));
  const historicalValidation=backtestResult?tab==="dixon-coles"?{label:"Dixon–Coles",accuracy:backtestResult.accuracy,brier:backtestResult.brier,logLoss:backtestResult.logLoss,ece:backtestResult.calibrationEce,tested:backtestResult.tested}:tab==="poisson"?{label:"League-average Poisson baseline",accuracy:backtestResult.baselineAccuracy,brier:backtestResult.baselineBrier,logLoss:backtestResult.baselineLogLoss,ece:backtestResult.baselineCalibrationEce,tested:backtestResult.tested}:tab==="xg"?{label:"xG model",tested:0}:{label:"Elo model",tested:0}:null;

  const filteredMatches=useMemo(()=>{
    const term=matchSearch.trim().toLowerCase();
    return matches.filter(m=>{
      const home=String(teamNames[m.home_team_id]||m.home_team_id||"");
      const away=String(teamNames[m.away_team_id]||m.away_team_id||"");
      const date=String(m.kickoff_at||"").slice(0,10);
      const statusText=String(m.status||"").toLowerCase();
      const isFinished=["finished","complete","completed"].some(x=>statusText.includes(x));
      const isLive=["live","in_play","in-play"].some(x=>statusText.includes(x));
      const statusMatch=matchStatusFilter==="all"||(matchStatusFilter==="finished"&&isFinished)||(matchStatusFilter==="live"&&isLive)||(matchStatusFilter==="upcoming"&&!isFinished&&!isLive);
      const score=m.home_score!==null&&m.home_score!==undefined&&m.away_score!==null&&m.away_score!==undefined?String(m.home_score)+"-"+String(m.away_score):"";
      const searchable=[home,away,score,m.status,m.provider_id].join(" ").toLowerCase();
      return (!term||searchable.includes(term))&&statusMatch&&(!matchDateFrom||date>=matchDateFrom)&&(!matchDateTo||date<=matchDateTo);
    });
  },[matches,teamNames,matchSearch,matchStatusFilter,matchDateFrom,matchDateTo]);

  const loadCompetition=useCallback(async (competitionId: string) => {
    if(!competitionId) return;
    const requestId=++competitionRequestRef.current;
    setBusy(true); setError("");
    try {
      const [s,t,ts,m] = await Promise.all([
        fetchRows("standings",[query("equal","competition_id",[competitionId])]),
        fetchRows("teams",[query("equal","competition_id",[competitionId]),query("equal","season",[SEASON])],true),
        fetchRows("team_season_stats",[query("equal","competition_id",[competitionId]),query("equal","season",[SEASON])],true),
        fetchRows("matches",[query("equal","season",[SEASON]),query("equal","competition_id",[competitionId])],true)
      ]);
      if(requestId!==competitionRequestRef.current)return;
      setStandings(s.rows.sort((a,b)=>n(b.points)-n(a.points)||n(b.goal_difference)-n(a.goal_difference)||n(b.goals_for)-n(a.goals_for)));
      setTeams(attachTeamIds(t.rows,ts.rows)); setTeamStats(ts.rows);
      setMatches(dedupeFixtureRows(m.rows).sort((a,b)=>new Date(String(b.kickoff_at||0)).getTime()-new Date(String(a.kickoff_at||0)).getTime()));
    } catch(e) { if(requestId===competitionRequestRef.current)setError(e instanceof Error?e.message:"Could not load competition data."); }
    finally { if(requestId===competitionRequestRef.current)setBusy(false); }
  },[]);

  useEffect(()=>{
    (async()=>{
      try {
        const [c,m,globalTeams,globalStats]=await Promise.all([
          fetchRows("competitions",[query("equal","season",[SEASON])],true),
          fetchRows("matches",[query("equal","season",[SEASON])]),
          fetchRows("teams",[query("equal","season",[SEASON])],true),
          fetchRows("team_season_stats",[query("equal","season",[SEASON])],true)
        ]);
        setAllTeams(attachTeamIds(globalTeams.rows,globalStats.rows)); setAllTeamStats(globalStats.rows);
        if(globalStats.rows.length)setDirectoryTeamId(String(globalStats.rows[0].team_id));
        const sorted=c.rows.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
        setCompetitions(sorted); setMatchesTotal(m.total);
        if(sorted.length){const defaultCompetitionId=String(sorted[0].$id);setSelected(defaultCompetitionId);setModelLeagueId(defaultCompetitionId);setCalculatorLeagueId(defaultCompetitionId);setStatus(`Connected · ${sorted.length} competitions · ${m.total.toLocaleString()} match records`);}
        else setStatus("No 2026/27 competitions found.");
      } catch(e) { setStatus("Data connection failed."); setError(e instanceof Error?e.message:"Could not load published data snapshots."); }
    })();
  },[]);

  useEffect(()=>{ if(selected){setSelectedMatch(null);loadCompetition(selected);} },[selected,loadCompetition]);
  useEffect(()=>{
    let active=true;
    if(!calculatorLeagueId){setCalculatorMatches([]);return;}
    fetchRows("matches",[query("equal","season",[SEASON]),query("equal","competition_id",[calculatorLeagueId])],true)
      .then(result=>{if(active)setCalculatorMatches(result.rows);})
      .catch(()=>{if(active)setCalculatorMatches([]);});
    return ()=>{active=false;};
  },[calculatorLeagueId]);
  useEffect(()=>{ if(selectedMatch) matchDetailRef.current?.scrollIntoView({behavior:"smooth",block:"start"}); },[selectedMatch]);

  const openMatch = async (match: Row) => {
    const requestId=++matchRequestRef.current;
    setSelectedMatch(match); setMatchStats([]); setMatchStatsError(""); setMatchStatsBusy(true);
    try {
      const result = await fetchRows("team_match_stats", [query("equal","match_id",[match.provider_id])]);
      if(requestId!==matchRequestRef.current)return;
      setMatchStats(result.rows);
      if (!result.rows.length) setMatchStatsError("No match statistics have been imported for this match yet.");
    } catch (e) {
      if(requestId===matchRequestRef.current)setMatchStatsError(e instanceof Error ? e.message : "Could not load match statistics.");
    } finally { if(requestId===matchRequestRef.current)setMatchStatsBusy(false); }
  };


  const runChronologicalBacktest = async () => {
    setBacktestBusy(true);setBacktestError("");setBacktestResult(null);
    try {
      // One chronological evaluation across every competition in the selected season.
      const loaded=await fetchRows("matches",[query("equal","season",[SEASON])],true);
      const valid=(loaded.rows||[]).filter(m=>{
        const s=String(m.status||"").toLowerCase();
        const done=["finished","complete","completed"].some(x=>s.includes(x));
        const date=Date.parse(String(m.kickoff_at||""));
        return done&&Number.isFinite(date)&&m.competition_id&&m.home_team_id&&m.away_team_id&&String(m.home_team_id)!==String(m.away_team_id)&&m.home_score!==null&&m.home_score!==undefined&&String(m.home_score).trim()!==""&&m.away_score!==null&&m.away_score!==undefined&&String(m.away_score).trim()!==""&&Number.isInteger(Number(m.home_score))&&Number.isInteger(Number(m.away_score))&&Number(m.home_score)>=0&&Number(m.away_score)>=0;
      }).sort((a,b)=>Date.parse(String(a.kickoff_at))-Date.parse(String(b.kickoff_at)));
      if(!valid.length)throw new Error("No completed, valid 2026/27 matches were found.");
      const groups=new Map<string,Row[]>();
      for(const m of valid){const id=String(m.competition_id);if(!groups.has(id))groups.set(id,[]);groups.get(id)!.push(m);}
      const minimumTraining=30;
      let tested=0,skipped=0,trainingStart=0,trainingEnd=0,correct=0,brierSum=0,logLossSum=0,goalMaeSum=0,rhoSum=0,rhoMin=Infinity,rhoMax=-Infinity,rhoAbsSum=0,baseCorrect=0,baseBrier=0,baseLogLoss=0,baseGoalMae=0,teamBaseCorrect=0,teamBaseBrier=0,teamBaseLogLoss=0,teamBaseGoalMae=0,originalCorrect=0,originalBrier=0,originalLogLoss=0,originalGoalMae=0;
      let testFrom="",testTo="";
      const makeCalibration=()=>Array.from({length:10},()=>({count:0,confidence:0,correct:0}));
      const calibration=makeCalibration(),baselineCalibration=makeCalibration(),teamBaselineCalibration=makeCalibration(),originalCalibration=makeCalibration();
      const recordCalibration=(bins:{count:number;confidence:number;correct:number}[],outcomes:number[],actual:number)=>{const confidence=Math.max(...outcomes),index=Math.min(9,Math.floor(confidence*10)),predicted=outcomes.indexOf(confidence);bins[index].count++;bins[index].confidence+=confidence;if(predicted===actual)bins[index].correct++;};
      const meanGoalError=(grid:number[][],actualH:number,actualA:number)=>{let total=0,eh=0,ea=0;grid.forEach((row,h)=>row.forEach((p,a)=>{total+=p;eh+=h*p;ea+=a*p;}));return total?((Math.abs(eh/total-actualH)+Math.abs(ea/total-actualA))/2):0;};
      // Each competition gets its own league averages and fitted team parameters.
      for(const [,competitionMatches] of groups){
        const finished=competitionMatches;
        if(finished.length<=minimumTraining){skipped+=finished.length;continue;}
        const kickoffDay=(m:Row)=>new Date(String(m.kickoff_at)).toISOString().slice(0,10);
        let testStart=minimumTraining;
        while(testStart<finished.length&&kickoffDay(finished[testStart])===kickoffDay(finished[testStart-1]))testStart++;
        trainingStart+=testStart;
        trainingEnd+=finished.length-1;
        for(let i=testStart;i<finished.length;){
          const day=kickoffDay(finished[i]);
          let batchEnd=i+1;
          while(batchEnd<finished.length&&kickoffDay(finished[batchEnd])===day)batchEnd++;
          const train=finished.slice(0,i),batch=finished.slice(i,batchEnd);
          const stats:Record<string,{hp:number;ap:number;hgf:number;hga:number;agf:number;aga:number}>={};
          let homeGoals=0,awayGoals=0;
          for(const m of train){
            const hg=Number(m.home_score),ag=Number(m.away_score);
            homeGoals+=hg;awayGoals+=ag;
            const h=String(m.home_team_id),a=String(m.away_team_id);
            stats[h]??={hp:0,ap:0,hgf:0,hga:0,agf:0,aga:0};
            stats[a]??={hp:0,ap:0,hgf:0,hga:0,agf:0,aga:0};
            stats[h].hp++;stats[h].hgf+=hg;stats[h].hga+=ag;
            stats[a].ap++;stats[a].agf+=ag;stats[a].aga+=hg;
          }
          const leagueHome=homeGoals/train.length,leagueAway=awayGoals/train.length;
          if(!(leagueHome>0&&leagueAway>0)){skipped+=batch.length;i=batchEnd;continue;}
          const fitted=fitDixonColes(train,leagueHome,leagueAway,180);
          for(const fixture of batch){
            const hs=stats[String(fixture.home_team_id)],as=stats[String(fixture.away_team_id)];
            if(!hs?.hp||!as?.ap){skipped++;continue;}
            const lambdaH=Math.exp(fitted.mu+fitted.homeAdv+fitted.attack[String(fixture.home_team_id)]-fitted.defence[String(fixture.away_team_id)]);
            const lambdaA=Math.exp(fitted.mu+fitted.attack[String(fixture.away_team_id)]-fitted.defence[String(fixture.home_team_id)]);
            if(!validExpectedGoals(lambdaH,lambdaA)){skipped++;continue;}
            const grid=scoreMatrix(lambdaH,lambdaA,fitted.rho,true),probs=probabilities(grid);
            const actualH=Number(fixture.home_score),actualA=Number(fixture.away_score),actual=actualH>actualA?0:actualH===actualA?1:2;
            const outcomes=[probs.home,probs.draw,probs.away],predicted=outcomes.indexOf(Math.max(...outcomes));
            recordCalibration(calibration,outcomes,actual);
            if(predicted===actual)correct++;
            brierSum+=outcomes.reduce((sum,p,j)=>sum+(p-(j===actual?1:0))**2,0);
            logLossSum-=Math.log(Math.max(1e-12,outcomes[actual]));
            goalMaeSum+=meanGoalError(grid,actualH,actualA);
            rhoSum+=fitted.rho;rhoMin=Math.min(rhoMin,fitted.rho);rhoMax=Math.max(rhoMax,fitted.rho);rhoAbsSum+=Math.abs(fitted.rho);
            const baseGrid=scoreMatrix(leagueHome,leagueAway,0,false),baseProb=probabilities(baseGrid),baseOutcomes=[baseProb.home,baseProb.draw,baseProb.away];
            recordCalibration(baselineCalibration,baseOutcomes,actual);
            if(baseOutcomes.indexOf(Math.max(...baseOutcomes))===actual)baseCorrect++;
            baseBrier+=baseOutcomes.reduce((sum,p,j)=>sum+(p-(j===actual?1:0))**2,0);
            baseLogLoss-=Math.log(Math.max(1e-12,baseOutcomes[actual]));
            baseGoalMae+=meanGoalError(baseGrid,actualH,actualA);
            const shrinkRate=(rate:number,league:number,count:number)=>league+(count/(count+5))*(rate-league);
            const originalH=shrinkRate(hs.hgf/hs.hp,leagueHome,hs.hp)*shrinkRate(as.aga/as.ap,leagueHome,as.ap)/leagueHome;
            const originalA=shrinkRate(as.agf/as.ap,leagueAway,as.ap)*shrinkRate(hs.hga/hs.hp,leagueAway,hs.hp)/leagueAway;
            const originalGrid=scoreMatrix(originalH,originalA,0,false),originalProb=probabilities(originalGrid),originalOutcomes=[originalProb.home,originalProb.draw,originalProb.away];
            recordCalibration(originalCalibration,originalOutcomes,actual);
            if(originalOutcomes.indexOf(Math.max(...originalOutcomes))===actual)originalCorrect++;
            originalBrier+=originalOutcomes.reduce((sum,p,j)=>sum+(p-(j===actual?1:0))**2,0);
            originalLogLoss-=Math.log(Math.max(1e-12,originalOutcomes[actual]));
            originalGoalMae+=meanGoalError(originalGrid,actualH,actualA);
            const teamH=(hs.hgf+2*leagueHome)/(hs.hp+2)*(as.aga+2*leagueHome)/(as.ap+2)/leagueHome;
            const teamA=(as.agf+2*leagueAway)/(as.ap+2)*(hs.hga+2*leagueAway)/(hs.hp+2)/leagueAway;
            const teamGrid=scoreMatrix(teamH,teamA,0,false),teamProb=probabilities(teamGrid),teamOutcomes=[teamProb.home,teamProb.draw,teamProb.away];
            recordCalibration(teamBaselineCalibration,teamOutcomes,actual);
            if(teamOutcomes.indexOf(Math.max(...teamOutcomes))===actual)teamBaseCorrect++;
            teamBaseBrier+=teamOutcomes.reduce((sum,p,j)=>sum+(p-(j===actual?1:0))**2,0);
            teamBaseLogLoss-=Math.log(Math.max(1e-12,teamOutcomes[actual]));
            teamBaseGoalMae+=meanGoalError(teamGrid,actualH,actualA);
            tested++;
            const date=String(fixture.kickoff_at||"");
            if(!testFrom||Date.parse(date)<Date.parse(testFrom))testFrom=date;
            if(!testTo||Date.parse(date)>Date.parse(testTo))testTo=date;
          }
          i=batchEnd;
        }
      }
      if(!tested)throw new Error("No test matches could be evaluated. Competitions need at least 31 completed matches and teams need prior home and away records.");
      const toBins=(values:typeof calibration)=>values.map((b,i)=>({lower:i/10,upper:(i+1)/10,count:b.count,meanConfidence:b.count?b.confidence/b.count:0,observedAccuracy:b.count?b.correct/b.count:0}));
      const calibrationBins=toBins(calibration),baselineCalibrationBins=toBins(baselineCalibration),teamBaselineCalibrationBins=toBins(teamBaselineCalibration),originalCalibrationBins=toBins(originalCalibration);
      const ece=(bins:ReturnType<typeof toBins>)=>bins.reduce((sum,b)=>sum+(b.count/tested)*Math.abs(b.meanConfidence-b.observedAccuracy),0);
      const emptyClass={overCorrect:0,overCount:0,underCorrect:0,underCount:0,correct:0,overBrier:0,overLogLoss:0,overProbabilitySum:0};
      const ou25={dc:{...emptyClass},league:{...emptyClass},team:{...emptyClass}};
      setBacktestResult({tested,skipped,trainingStart,trainingEnd,accuracy:correct/tested,brier:brierSum/tested,logLoss:logLossSum/tested,goalMae:goalMaeSum/tested,rho:rhoSum/tested,rhoMin:Number.isFinite(rhoMin)?rhoMin:0,rhoMax:Number.isFinite(rhoMax)?rhoMax:0,rhoMeanAbs:rhoAbsSum/tested,baselineAccuracy:baseCorrect/tested,baselineBrier:baseBrier/tested,baselineLogLoss:baseLogLoss/tested,baselineGoalMae:baseGoalMae/tested,teamBaselineAccuracy:teamBaseCorrect/tested,teamBaselineBrier:teamBaseBrier/tested,teamBaselineLogLoss:teamBaseLogLoss/tested,teamBaselineGoalMae:teamBaseGoalMae/tested,originalAccuracy:originalCorrect/tested,originalBrier:originalBrier/tested,originalLogLoss:originalLogLoss/tested,originalGoalMae:originalGoalMae/tested,halfLifeDays:180,testFrom,testTo,calibrationBins,calibrationEce:ece(calibrationBins),baselineCalibrationBins,baselineCalibrationEce:ece(baselineCalibrationBins),teamBaselineCalibrationBins,teamBaselineCalibrationEce:ece(teamBaselineCalibrationBins),originalCalibrationBins,originalCalibrationEce:ece(originalCalibrationBins),ou25});
    } catch(e) {setBacktestError(e instanceof Error?e.message:"Full-season backtest failed.");}
    finally {setBacktestBusy(false);}
  };

  const tabs: {id:Tab;label:string}[]=[{id:"overview",label:"Overview"},{id:"leagues",label:"League table"},{id:"teams",label:"Teams"},{id:"fixtures",label:"Fixtures & results"},{id:"league-stats",label:"League stats"},{id:"poisson",label:"Poisson"},{id:"dixon-coles",label:"Dixon–Coles"},{id:"xg",label:"xG"},{id:"elo",label:"Elo"},{id:"manual",label:"Manual data"}];
  return <main className="app">
    <header className="top"><div className="topinner"><div className="brand">FOOTBALL<span>.</span></div><div style={{display:"flex",alignItems:"center",gap:12}}><a href="/Football-/markets/" style={{color:"#eee",textDecoration:"none",border:"1px solid #444",borderRadius:24,padding:"8px 12px",fontSize:11,fontWeight:800,letterSpacing:".08em"}}>MARKET ANALYSIS ↗</a><div className="season">SEASON 2026/27</div></div></div></header>
    <div className="shell">
      <section className="hero"><div className="eyebrow">Football data & statistical models</div><h1>See the game<br/>through numbers.</h1><p>League standings, team performance, fixtures and transparent statistical modelling for the 2026/27 season.</p></section>
      <nav className="nav">{tabs.map(t=><button key={t.id} className={tab===t.id?"active":""} onClick={()=>setTab(t.id)}>{t.label}</button>)}</nav>
      {error&&<div className="notice error">{error}</div>}
      {tab==="manual"&&<section className="grid">
        <div className="card span12">
          <div className="cardhead"><h2>Manual data entry</h2><span className="pill">Read-only site</span></div>
          <p className="muted">Manual changes are not currently available from this page. The website is hosted as a static GitHub Pages site, so it cannot securely write directly to Neon.</p>
          <div className="notice">The published data is refreshed by the GitHub Actions import workflow. A secure server-side write service is required before manual fixture or result entry can be enabled.</div>
          <p className="small">Do not enter database URLs, API keys, or other credentials into the website. Existing Neon data and published snapshots are not changed by this page.</p>
        </div>
      </section>}
      {tab==="overview"&&<section className="grid">
        <div className="card span8"><div className="cardhead"><h2>Competition overview</h2><span className="pill">2026/27</span></div><div className="stats"><Stat value={competitions.length||"—"} label="Competitions"/><Stat value={matchesTotal?matchesTotal.toLocaleString():"—"} label="Matches recorded"/><Stat value={allTeamStats.length?allTeamStats.length.toLocaleString():"—"} label="Team stat rows loaded"/><Stat value={busy?"Updating":"Connected"} label="Connection"/></div><p className="small">Match totals are read from the published Neon snapshots. Detailed data loads for the selected competition.</p></div>
        <div className="card span4"><div className="cardhead"><h2>Data connection</h2><span className="pill">Read-only status</span></div><p className="muted">{status}</p><div className="notice">Read-only published data from Neon via GitHub Pages. No database credentials are exposed to the browser.</div></div>
        <div className="card span12"><div className="cardhead"><h2>Competitions</h2><span className="small">{competitions.length} connected</span></div><div className="stats compgrid">{competitions.map(c=><button className="stat comp" key={c.$id} onClick={()=>{setSelected(c.$id);setTab("leagues");}}><span>{c.name}</span><b>Open →</b></button>)}</div></div>
        <div className="card span6"><h2>What this site tracks</h2><p className="muted">Home and away goals, goals conceded, expected goals (xG), standings, form, scoring patterns and team performance.</p></div>
        <div className="card span6"><h2>Model methodology</h2><p className="muted">Poisson goal distributions and Dixon–Coles low-score adjustment, with transparent inputs, uncertainty and validation.</p></div>
      </section>}
      {tab==="leagues"&&<section className="card"><div className="cardhead"><h2>League tables</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div>
        <p className="small">{selectedName} · {busy?"Loading…":filteredStandings.length+" of "+standings.length+" clubs shown"}</p>
        <div className="table-search"><div className="table-search-main"><input aria-label="Search league table" type="search" placeholder="Search club, points, goals, form…" value={tableSearch} onChange={e=>setTableSearch(e.target.value)}/><select aria-label="Sort league table" value={tableSort} onChange={e=>setTableSort(e.target.value)}><option value="points">Sort: Points</option><option value="gd">Sort: Goal difference</option><option value="gf">Sort: Goals scored</option><option value="played">Sort: Played</option><option value="ppg">Sort: Points per game</option><option value="name">Sort: Club name</option></select></div>
        <div className="table-filters"><label>Minimum points<input type="number" min="0" placeholder="Any" value={tableMinPoints} onChange={e=>setTableMinPoints(e.target.value)}/></label><label>Minimum goal difference<input type="number" placeholder="Any" value={tableMinGD} onChange={e=>setTableMinGD(e.target.value)}/></label><label>Quick view<select value={tableView} onChange={e=>setTableView(e.target.value)}><option value="all">All clubs</option><option value="top4">Top 4</option><option value="top6">Top 6</option><option value="topHalf">Top half</option><option value="bottom5">Bottom 5</option></select></label><button className="matchopen" onClick={()=>{setTableSearch("");setTableSort("points");setTableView("all");setTableMinPoints("");setTableMinGD("");}}>Reset</button></div></div>
        <div className="tablewrap league-table"><table><thead><tr>{["Pos","Club","P","W","D","L","GF","GA","GD","Pts","PPG","Form"].map((x,i)=><th className={i>1?"num":""} key={x}>{x}</th>)}</tr></thead><tbody>{filteredStandings.length?filteredStandings.map(x=><tr key={x.$id}><td className="position">{standings.findIndex(y=>y.$id===x.$id)+1}</td><td className="team"><TeamLabel name={teamNames[x.team_id]||x.team_id} logo={teamById[x.team_id]?.image_url}/></td>{["played","won","drawn","lost","goals_for","goals_against","goal_difference","points"].map(k=><td className="num" key={k}>{fmt(x[k])}</td>)}<td className="num">{n(x.played)?(n(x.points)/n(x.played)).toFixed(2):"—"}</td><td className="form-cell">{fmt(x.form)}</td></tr>):<tr><td colSpan={12} className="muted">No clubs match these search filters.</td></tr>}</tbody></table></div><p className="small table-footnote">PPG = points per game. Form is shown only when supplied by the standings data. Sorting does not change the official position.</p></section>}
      {tab==="league-stats"&&<section className="grid">
        <div className="card span12">
          <div className="cardhead"><h2>League statistics · 2026/27</h2><label className="small">Select league <select aria-label="Select league for statistics" value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Select a league</option>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></label></div>
          <p className="small">{selectedName} · season-to-date statistics from the published team-season records. Missing xG values are excluded, not treated as zero.</p>
          <div className="stats"><Stat value={teamStats.length.toLocaleString()} label="Team records"/><Stat value={leagueAverages.homePlayed.toLocaleString()} label="Home matches recorded"/><Stat value={leagueAverages.awayPlayed.toLocaleString()} label="Away matches recorded"/><Stat value={leagueAverages.overall.toFixed(2)} label="Goals per match"/><Stat value={leagueAverages.home.toFixed(2)} label="Home goals / match"/><Stat value={leagueAverages.away.toFixed(2)} label="Away goals / match"/><Stat value={leagueAverages.homeXg?leagueAverages.homeXg.toFixed(2):"—"} label="Home xG / match"/><Stat value={leagueAverages.awayXg?leagueAverages.awayXg.toFixed(2):"—"} label="Away xG / match"/></div>
          <div className="tablewrap"><table><thead><tr><th>Team</th><th className="num">Home P</th><th className="num">Away P</th><th className="num">Home GF / match</th><th className="num">Away GF / match</th><th className="num">Home GA / match</th><th className="num">Away GA / match</th><th className="num">Home xG / match</th><th className="num">Away xG / match</th><th className="num">Home xGA / match</th><th className="num">Away xGA / match</th></tr></thead><tbody>
            {sortedTeamStats.map(t=>{const avg=(v:unknown,p:unknown)=>n(p)>0&&v!==null&&v!==undefined&&v!==""?(n(v)/n(p)).toFixed(2):"—";return <tr key={t.$id}><td className="team">{teamNames[String(t.team_id)]||t.team_id}</td><td className="num">{fmt(t.home_played)}</td><td className="num">{fmt(t.away_played)}</td><td className="num">{avg(t.home_goals_for,t.home_played)}</td><td className="num">{avg(t.away_goals_for,t.away_played)}</td><td className="num">{avg(t.home_goals_against,t.home_played)}</td><td className="num">{avg(t.away_goals_against,t.away_played)}</td><td className="num">{avg(t.home_xg,t.home_played)}</td><td className="num">{avg(t.away_xg,t.away_played)}</td><td className="num">{avg(t.home_xga,t.home_played)}</td><td className="num">{avg(t.away_xga,t.away_played)}</td></tr>;})}
            {!sortedTeamStats.length&&<tr><td colSpan={11} className="muted">No team statistics are available for this league yet.</td></tr>}
          </tbody></table></div>
          <p className="small">P = appearances · GF = goals for · GA = goals against. Rates use the corresponding home or away appearances. xG and xGA appear only where supplied by the provider.</p>
        </div>
      </section>}
      {tab==="teams"&&<section className="grid">
        <div className="card span12"><div className="cardhead"><h2>Team directory · all competitions</h2><span className="pill">{allTeams.length} teams</span></div><p className="muted">Search every team available in the 2026/27 database and open its season performance profile.</p><div className="table-search"><div className="table-search-main"><input type="search" aria-label="Search all teams" placeholder="Search any team or competition…" value={teamDirectorySearch} onChange={e=>setTeamDirectorySearch(e.target.value)}/><select aria-label="Select team profile" value={directorySelected?String(directorySelected.team_id):directoryTeamId} onChange={e=>setDirectoryTeamId(e.target.value)}><option value="">Choose team</option>{filteredDirectoryRows.map(s=><option key={s.$id} value={s.team_id}>{s.team?.name||s.team_id}</option>)}</select></div><p className="small">{filteredDirectoryRows.length} matching team records · across all competitions</p></div>
        {directorySelected&&<><div className="cardhead"><h2><TeamLabel name={directorySelected.team?.name||directorySelected.team_id} logo={directorySelected.team?.image_url}/></h2><span className="pill">{competitions.find(x=>x.$id===directorySelected.team?.competition_id)?.name||"Competition"}</span></div><div className="stats"><Stat value={n(directorySelected.home_played)+n(directorySelected.away_played)} label="Total matches played"/><Stat value={directorySelected.home_played??"—"} label="Home matches"/><Stat value={directorySelected.away_played??"—"} label="Away matches"/><Stat value={n(directorySelected.home_goals_for)+n(directorySelected.away_goals_for)} label="Total goals scored"/></div><div className="stats team-average-grid" style={{marginTop:10}}><Stat value={directorySelected.home_played?(n(directorySelected.home_goals_for)/n(directorySelected.home_played)).toFixed(2):"—"} label="Home goals scored / match"/><Stat value={directorySelected.home_played?(n(directorySelected.home_goals_against)/n(directorySelected.home_played)).toFixed(2):"—"} label="Home goals conceded / match"/><Stat value={directorySelected.away_played?(n(directorySelected.away_goals_for)/n(directorySelected.away_played)).toFixed(2):"—"} label="Away goals scored / match"/><Stat value={directorySelected.away_played?(n(directorySelected.away_goals_against)/n(directorySelected.away_played)).toFixed(2):"—"} label="Away goals conceded / match"/><Stat value={(n(directorySelected.home_played)+n(directorySelected.away_played))?((n(directorySelected.home_goals_for)+n(directorySelected.away_goals_for))/(n(directorySelected.home_played)+n(directorySelected.away_played))).toFixed(2):"—"} label="Overall goals scored / match"/><Stat value={(n(directorySelected.home_played)+n(directorySelected.away_played))?((n(directorySelected.home_goals_against)+n(directorySelected.away_goals_against))/(n(directorySelected.home_played)+n(directorySelected.away_played))).toFixed(2):"—"} label="Overall goals conceded / match"/><Stat value={directorySelected.home_played&&directorySelected.away_played&&directorySelected.home_xg!=null&&directorySelected.away_xg!=null?((n(directorySelected.home_xg)+n(directorySelected.away_xg))/(n(directorySelected.home_played)+n(directorySelected.away_played))).toFixed(2):"—"} label="xG / match · PitchAPI"/><Stat value={directorySelected.home_played&&directorySelected.away_played&&directorySelected.home_xga!=null&&directorySelected.away_xga!=null?((n(directorySelected.home_xga)+n(directorySelected.away_xga))/(n(directorySelected.home_played)+n(directorySelected.away_played))).toFixed(2):"—"} label="xGA / match · PitchAPI"/></div></>}
        <div className="tablewrap team-directory-table"><table><thead><tr>{["Team","Competition","Total P","Home P","Away P","Home GF/MP","Home GA/MP","Away GF/MP","Away GA/MP","Overall GF/MP","Overall GA/MP","xG/MP","xGA/MP"].map((x,i)=><th className={i>1?"num":""} key={x}>{x}</th>)}</tr></thead><tbody>{filteredDirectoryRows.map(x=>{const played=n(x.home_played)+n(x.away_played);const avg=(total:unknown,matches:unknown)=>n(matches)>0?(n(total)/n(matches)).toFixed(2):"—";return <tr key={x.$id} onClick={()=>setDirectoryTeamId(String(x.team_id))} style={{cursor:"pointer"}}><td className="team"><TeamLabel name={x.team?.name||x.team_id} logo={x.team?.image_url}/></td><td>{competitions.find(c=>c.$id===x.team?.competition_id)?.name||"—"}</td><td className="num">{played}</td><td className="num">{fmt(x.home_played)}</td><td className="num">{fmt(x.away_played)}</td>{[avg(x.home_goals_for,x.home_played),avg(x.home_goals_against,x.home_played),avg(x.away_goals_for,x.away_played),avg(x.away_goals_against,x.away_played),avg(n(x.home_goals_for)+n(x.away_goals_for),played),avg(n(x.home_goals_against)+n(x.away_goals_against),played),x.home_xg==null||x.away_xg==null?"—":avg(n(x.home_xg)+n(x.away_xg),played),x.home_xga==null||x.away_xga==null?"—":avg(n(x.home_xga)+n(x.away_xga),played)].map((v,i)=><td className="num" key={i}>{v}</td>)}</tr>})}{!filteredDirectoryRows.length&&<tr><td colSpan={13} className="muted">No teams match this search.</td></tr>}</tbody></table></div><p className="small">MP = matches played. GF/MP = goals scored per match; GA/MP = goals conceded per match. Overall averages combine home and away matches. Missing xG values remain unavailable, not zero.</p></div>
      </section>}
      {tab==="fixtures"&&<section className="card"><div className="cardhead"><h2>Fixtures & results</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div><p className="small">{filteredMatches.length} of {matches.length} matches · {selectedName} · newest first. Select a match to open its details.</p>
        <div className="match-search">
          <div className="search-main"><input aria-label="Search matches" type="search" placeholder="Search team, score or match…" value={matchSearch} onChange={e=>setMatchSearch(e.target.value)}/><select aria-label="Filter match status" value={matchStatusFilter} onChange={e=>setMatchStatusFilter(e.target.value)}><option value="all">All matches</option><option value="finished">Finished</option><option value="upcoming">Upcoming</option><option value="live">Live</option></select></div>
          <div className="search-dates"><label>From <input type="date" value={matchDateFrom} onChange={e=>setMatchDateFrom(e.target.value)}/></label><label>To <input type="date" value={matchDateTo} onChange={e=>setMatchDateTo(e.target.value)}/></label><button className="matchopen" onClick={()=>{setMatchSearch("");setMatchStatusFilter("all");setMatchDateFrom("");setMatchDateTo("");}}>Clear filters</button></div>
        </div>
        <div className="tablewrap"><table><thead><tr><th>Date</th><th>Home</th><th className="num">Score</th><th>Away</th><th>Status</th></tr></thead><tbody>{filteredMatches.map(m=><tr key={m.$id}><td>{escDate(m.kickoff_at)}</td><td><TeamLabel name={teamNames[m.home_team_id]||m.home_team_id} logo={teamById[m.home_team_id]?.image_url}/></td><td className="num">{fmt(m.home_score)} – {fmt(m.away_score)}</td><td><TeamLabel name={teamNames[m.away_team_id]||m.away_team_id} logo={teamById[m.away_team_id]?.image_url}/></td><td><button className="matchopen" onClick={()=>openMatch(m)}>Details ↗</button></td></tr>)}{!filteredMatches.length&&<tr><td colSpan={5} className="muted">No matches match these filters.</td></tr>}        
        </tbody></table></div>
        {selectedMatch&&<div className="matchdetail" ref={matchDetailRef}>
          <div className="cardhead"><h2>Match details</h2><button className="matchopen" onClick={()=>{matchRequestRef.current++;setSelectedMatch(null);setMatchStatsBusy(false);}}>Close ×</button></div>
          <div className="matchscore"><span><TeamLabel name={teamNames[selectedMatch.home_team_id]||selectedMatch.home_team_id} logo={teamById[selectedMatch.home_team_id]?.image_url}/></span><b>{fmt(selectedMatch.home_score)} – {fmt(selectedMatch.away_score)}</b><span><TeamLabel name={teamNames[selectedMatch.away_team_id]||selectedMatch.away_team_id} logo={teamById[selectedMatch.away_team_id]?.image_url}/></span></div>
          <p className="small">{escDate(selectedMatch.kickoff_at)} · {fmt(selectedMatch.status)}</p>
          {matchStatsBusy?<p className="muted">Loading match statistics…</p>:matchStatsError?<div className="notice">{matchStatsError}</div>:<div className="tablewrap"><table><thead><tr><th>Team</th><th className="num">xG · PitchAPI</th><th className="num">xGA · PitchAPI</th><th className="num">Shots</th><th className="num">On target</th><th className="num">Possession</th></tr></thead><tbody>{matchStats.map(s=><tr key={s.$id}><td className="team"><TeamLabel name={teamNames[s.team_id]||s.team_id} logo={teamById[s.team_id]?.image_url}/></td><td className="num">{fmt(s.xg)}</td><td className="num">{fmt(s.xga)}</td><td className="num">{fmt(s.shots)}</td><td className="num">{fmt(s.shots_on_target)}</td><td className="num">{s.possession===null||s.possession===undefined?"—":fmt(s.possession)+"%"}</td></tr>)}</tbody></table></div>}
        </div>}

        </section>}
      {(tab==="poisson"||tab==="dixon-coles"||tab==="xg"||tab==="elo")&&<section className="grid">
        <div className="card span12">
          <div className="cardhead"><h2>{tab==="poisson"?"Poisson model":tab==="dixon-coles"?"Dixon–Coles model":tab==="xg"?"xG model":"Elo model"}</h2><label className="small">Competition <select aria-label="Select competition for Model Lab" value={calculatorLeagueId} onChange={e=>setCalculatorLeagueId(e.target.value)}><option value="">Select a competition</option>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></label></div>
          <p className="small">Educational football modelling using the published 2026/27 match and team-stat data. Each model is shown separately and uses real records; missing inputs are labelled rather than fabricated.</p>
          <div className="stats"><Stat value={calculatorLeagueAverages.overall.toFixed(2)} label="Goals per match"/><Stat value={calculatorLeagueAverages.home.toFixed(2)} label="Home goals / match"/><Stat value={calculatorLeagueAverages.away.toFixed(2)} label="Away goals / match"/><Stat value={calculatorLeagueTeamStats.length.toLocaleString()} label="Team-stat records"/></div>
                  <div className="model-controls">
            <label>Home team<select value={homeTeamId} onChange={e=>setHomeTeamId(e.target.value)}>{calculatorLeagueTeamStats.map(t=><option key={t.team_id} value={t.team_id}>{calculatorTeamNames[String(t.team_id)]||t.team_id}</option>)}</select></label>
            <label>Away team<select value={awayTeamId} onChange={e=>setAwayTeamId(e.target.value)}>{calculatorLeagueTeamStats.map(t=><option key={t.team_id} value={t.team_id}>{calculatorTeamNames[String(t.team_id)]||t.team_id}</option>)}</select></label>
            <label>Input data<select value={inputMode} onChange={e=>setInputMode(e.target.value)}><option value="goals">Goals scored / conceded</option><option value="xg">xG / xGA where available</option></select></label>
          </div>
        </div>
        {tab==="poisson"&&(<div className="card span12">
          <div className="cardhead"><h2>Poisson goal-rate model</h2><span className="pill">Live calculation</span></div>
          <p className="small">Poisson models goal counts using estimated scoring rates (lambda), built from team attack, opponent defence and competition scoring averages.</p>
          {homeTeamId===awayTeamId?<div className="notice">Choose two different teams.</div>:!validModel?<div className="notice">Model data is not available for this team pair yet. Check the selected competition and completed team statistics.</div>:<>
            <div className="lambda-grid"><div className="lambda"><span>{calculatorTeamNames[homeTeamId]||"Home"} · estimated goals</span><b>{modelLambdaHome.toFixed(2)}</b><small>Modelled home scoring rate</small></div><div className="lambda"><span>{calculatorTeamNames[awayTeamId]||"Away"} · estimated goals</span><b>{modelLambdaAway.toFixed(2)}</b><small>Modelled away scoring rate</small></div></div>
            <p className="small">Expected goals are average scoring rates, not guaranteed scores. The scoreline table shows the ten most likely exact scores under the independent Poisson assumptions.</p><h3 className="result-heading">Most likely scorelines</h3><div className="tablewrap"><table><thead><tr><th>Scoreline</th><th className="num">Probability</th></tr></thead><tbody>{scoreMatrix(modelLambdaHome,modelLambdaAway,0,false).flatMap((row,h)=>row.map((p,a)=>({score:`${h}–${a}`,p}))).sort((a,b)=>b.p-a.p).slice(0,10).map(x=><tr key={x.score}><td className="team">{x.score}</td><td className="num">{pct(x.p)}</td></tr>)}</tbody></table></div><p className="small"></p>
          </>}
        </div>)}
        {tab==="dixon-coles"&&(<div className="card span12"><div className="cardhead"><h2>Dixon–Coles model</h2><span className="pill">Low-score adjustment</span></div><p className="small">Dixon–Coles extends independent Poisson goal rates with a correction for low-scoring outcomes. Rho controls the adjustment; it is fitted from completed match history when enough data is available.</p>{validModel?<><div className="lambda-grid"><div className="lambda"><span>Home expected goals</span><b>{modelLambdaHome.toFixed(3)}</b></div><div className="lambda"><span>Away expected goals</span><b>{modelLambdaAway.toFixed(3)}</b></div></div><div className="stats"><Stat value={calculatorRho.toFixed(3)} label="Low-score rho"/><Stat value={fittedCalculator?fittedCalculator.observations.toLocaleString():"—"} label="Fitted matches"/><Stat value={fittedCalculator?"Fitted":"Fallback"} label="Parameter status"/><Stat value="180 days" label="Time-decay half-life"/></div><h3 className="result-heading">Most likely adjusted scorelines</h3><div className="tablewrap"><table><thead><tr><th>Scoreline</th><th className="num">Probability</th></tr></thead><tbody>{scoreMatrix(modelLambdaHome,modelLambdaAway,calculatorRho,true).flatMap((row,h)=>row.map((p,a)=>({score:`${h}–${a}`,p}))).sort((a,b)=>b.p-a.p).slice(0,10).map(x=><tr key={x.score}><td className="team">{x.score}</td><td className="num">{pct(x.p)}</td></tr>)}</tbody></table></div></>:<div className="notice">Select a competition and two different teams with valid data.</div>}</div>)}
        {tab==="elo"&&(<div className="card span12">
          <div className="cardhead"><h2>Elo team-strength ratings</h2><span className="pill">Independent model</span></div>
          <p className="small">Chronological replay of completed matches in this competition. Teams start at 1500; K=24 and a 60-point home advantage. Elo measures relative team strength, not expected goals.</p>
          <div className="stats"><Stat value={eloHomeRow?eloHomeRow.rating.toFixed(0):"—"} label={(calculatorTeamNames[homeTeamId]||"Home")+" Elo"}/><Stat value={eloAwayRow?eloAwayRow.rating.toFixed(0):"—"} label={(calculatorTeamNames[awayTeamId]||"Away")+" Elo"}/><Stat value={eloRows.length.toLocaleString()} label="Rated teams"/><Stat value={calculatorMatches.filter(m=>/finished|complete|completed|full time|ft/i.test(String(m.status||""))&&m.home_score!==null&&m.away_score!==null).length.toLocaleString()} label="Completed matches replayed"/></div>
          <div className="tablewrap"><table><thead><tr><th>Rank</th><th>Team</th><th className="num">Matches</th><th className="num">Elo</th></tr></thead><tbody>{eloRows.slice(0,12).map((x,i)=><tr key={x.id}><td>{i+1}</td><td className="team">{calculatorTeamNames[x.id]||x.id}</td><td className="num">{x.played}</td><td className="num">{x.rating.toFixed(0)}</td></tr>)}</tbody></table></div>
        </div>)}
        {tab==="xg"&&(<div className="card span12">
          <div className="cardhead"><h2>Expected Goals (xG) model</h2><span className="pill">{xgAvailable?"Inputs available":"Incomplete inputs"}</span></div>
          <p className="small">xG measures chance quality using provider expected-goal and expected-goals-against fields. Estimates are shown only when the selected teams have usable source data.</p>
          <div className="stats"><Stat value={calculatorLeagueAverages.homeXg?calculatorLeagueAverages.homeXg.toFixed(2):"—"} label="Competition home xG"/><Stat value={calculatorLeagueAverages.awayXg?calculatorLeagueAverages.awayXg.toFixed(2):"—"} label="Competition away xG"/><Stat value={xgAvailable?"Available":"Incomplete"} label="Selected pair data"/><Stat value={calculatorLeagueTeamStats.filter(t=>t.home_xg!==null&&t.home_xg!==undefined&&t.away_xg!==null&&t.away_xg!==undefined).length.toLocaleString()} label="Teams with xG fields"/></div>
          <div className="tablewrap"><table><thead><tr>{["Team","Home xG / match","Away xG / match","Home xGA / match","Away xGA / match"].map((v,i)=><th className={i?"num":""} key={v}>{v}</th>)}</tr></thead><tbody>{calculatorLeagueTeamStats.map(t=><tr key={t.$id}><td className="team">{calculatorTeamNames[String(t.team_id)]||t.team_id}</td>{[[t.home_xg,t.home_played],[t.away_xg,t.away_played],[t.home_xga,t.home_played],[t.away_xga,t.away_played]].map(([v,p],i)=><td className="num" key={i}>{v===null||v===undefined||v===""||!n(p)?"—":(n(v)/n(p)).toFixed(2)}</td>)}</tr>)}</tbody></table></div>
          {validModel&&xgAvailable?<><div className="lambda-grid"><div className="lambda"><span>Home xG-based estimate</span><b>{xgLambdaHome.toFixed(2)}</b></div><div className="lambda"><span>Away xG-based estimate</span><b>{xgLambdaAway.toFixed(2)}</b></div></div><h3 className="result-heading">Most likely xG-based scorelines</h3><div className="tablewrap"><table><thead><tr><th>Scoreline</th><th className="num">Probability</th></tr></thead><tbody>{scoreMatrix(xgLambdaHome,xgLambdaAway,0,false).flatMap((row,h)=>row.map((p,a)=>({score:`${h}–${a}`,p}))).sort((a,b)=>b.p-a.p).slice(0,10).map(x=><tr key={x.score}><td className="team">{x.score}</td><td className="num">{pct(x.p)}</td></tr>)}</tbody></table></div></>:<div className="notice">Complete xG/xGA inputs are not available for both selected teams. Missing values are not invented.</div>}
        </div>)}

         
         <ModelReport
          grid={activeModelGrid}
          lambdaHome={tab==="xg"?xgLambdaHome:tab==="elo"?originalLambdaHome:modelLambdaHome}
          lambdaAway={tab==="xg"?xgLambdaAway:tab==="elo"?originalLambdaAway:modelLambdaAway}
          outcomeOverride={activeOutcomeOverride}
          modelName={tab==="poisson"?"Poisson":tab==="dixon-coles"?"Dixon–Coles":tab==="xg"?"xG":"Elo + goal-rate distribution"}
          sampleCount={activeSampleCount}
          historical={historicalValidation}
        />
        {tab==="dixon-coles"&&(
        <div className="card span12">
          <h2>Dixon–Coles chronological validation</h2>
          <p className="small">Use the chronological backtest to compare goal-estimation errors on later matches. Training must only use matches available before each test date. Avoid judging a model on the same matches used to fit it.</p>
          <button className="matchopen" onClick={runChronologicalBacktest} disabled={backtestBusy}>{backtestBusy?"Running chronological test…":"Run chronological model validation"}</button>
          {backtestError&&<div className="notice error" role="alert">{backtestError}</div>}
          {backtestResult&&<div className="stats"><Stat value={backtestResult.tested.toLocaleString()} label="Out-of-sample matches"/><Stat value={backtestResult.goalMae.toFixed(3)} label="Mean goal MAE"/><Stat value={backtestResult.skipped.toLocaleString()} label="Skipped / insufficient data"/><Stat value={backtestResult.trainingEnd.toString()} label="Training boundary"/></div>}
          <p className="small">The report is for model-quality evaluation only. Results are not guarantees, and a small test sample should be treated cautiously.</p>
        </div>)}
      </section>}
      <footer className="footer">FOOTBALL · 2026/27 · Statistical information and educational modelling.</footer>
    </div>
    <style jsx global>{`
      *{box-sizing:border-box}body{margin:0;background:#090909;color:#f5f5f5;font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}button,input,select{font:inherit}.app{min-height:100vh;background:#090909}.top{position:sticky;top:0;z-index:5;background:#090909ed;backdrop-filter:blur(14px);border-bottom:1px solid #303030}.topinner,.shell{max-width:1200px;margin:auto;padding:0 18px}.topinner{height:66px;display:flex;align-items:center;justify-content:space-between}.brand{font-size:20px;font-weight:850;letter-spacing:-.8px}.brand span{color:#999}.season,.pill{border:1px solid #383838;border-radius:999px;padding:6px 10px;color:#ddd;font-size:12px}.hero{padding:30px 0 20px}.eyebrow{color:#aaa;text-transform:uppercase;letter-spacing:2px;font-size:10px;font-weight:700}.hero h1{font-size:clamp(28px,5vw,44px);line-height:1.05;letter-spacing:-1.7px;margin:8px 0}.hero p,.muted{color:#a1a1aa}.hero p{max-width:650px;margin:8px 0}.nav{display:flex;gap:7px;overflow:auto;padding:10px 0 16px;scrollbar-width:none}.nav button,select{border:1px solid #303030;background:#111;color:#bbb;border-radius:8px;padding:8px 12px;white-space:nowrap}.nav button.active{background:#f2f2f2;color:#090909;border-color:#f2f2f2}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:13px;padding-bottom:35px}.card{background:#141414;border:1px solid #303030;border-radius:13px;padding:16px;min-width:0}.span8{grid-column:span 8}.span4{grid-column:span 4}.span12{grid-column:span 12}.span6{grid-column:span 6}.cardhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:13px}.card h2{font-size:15px;margin:0 0 10px}.cardhead h2{margin:0}.small{font-size:11px;color:#a1a1aa}.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.stat{background:#1b1b1b;border:1px solid #303030;border-radius:10px;padding:12px;min-width:0}.stat b{display:block;font-size:23px;letter-spacing:-1px}.stat span{font-size:11px;color:#a1a1aa}.compgrid{grid-template-columns:repeat(4,minmax(0,1fr))}.comp{color:#eee;text-align:left;cursor:pointer}.comp b{font-size:12px;margin-top:5px}.tablewrap{overflow:auto;margin-top:12px}table{border-collapse:collapse;width:100%;min-width:650px;text-align:left}th{font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.7px;font-weight:650}td,th{padding:10px 8px;border-bottom:1px solid #292929}td{font-size:12px}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}.team{font-weight:650}.notice,.result{background:#1b1b1b;border:1px solid #3a3a3a;border-radius:9px;padding:12px;color:#c7c7c7;font-size:12px}.error{margin:10px 0;color:#ffd0d0}.primary{background:#f2f2f2;color:#090909;border:0;border-radius:8px;padding:10px 14px;font-weight:750;cursor:pointer}.field{display:grid;gap:6px;margin:12px 0}.field label{font-size:11px;color:#aaa}.field input{width:100%;background:#0d0d0d;color:white;border:1px solid #383838;border-radius:8px;padding:10px}.result{margin-top:12px} .table-search{display:grid;gap:10px;padding:12px;background:#101010;border:1px solid #303030;border-radius:10px;margin:13px 0}.table-search-main{display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:8px}.table-search-main input,.table-search-main select,.table-filters input,.table-filters select{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.table-filters{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.table-filters label{display:grid;gap:4px;color:#aaa;font-size:10px;flex:1;min-width:120px}.table-filters button{min-height:37px}.league-table table{min-width:760px}.league-table th,.league-table td{white-space:nowrap}.position{font-weight:800;color:#eee}.form-cell{color:#bbb;font-variant-numeric:tabular-nums}.table-footnote{margin-top:9px}.match-search{display:grid;gap:9px;padding:12px;background:#101010;border:1px solid #303030;border-radius:10px;margin-top:12px}.search-main{display:grid;grid-template-columns:minmax(0,1fr) 150px;gap:8px}.search-main input,.search-main select,.search-dates input{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.search-dates{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.search-dates label{display:grid;gap:4px;color:#aaa;font-size:10px;flex:1;min-width:120px}.search-dates button{min-height:37px}.matchopen{background:#222;color:#eee;border:1px solid #444;border-radius:7px;padding:6px 9px;cursor:pointer;font-size:11px}.matchdetail{margin-top:18px;padding:14px;border:1px solid #3a3a3a;border-radius:10px;background:#101010}.matchscore{display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:700}.matchscore b{font-size:20px;white-space:nowrap}.matchscore span{max-width:35%;overflow-wrap:anywhere}.model-tabs{display:flex;gap:7px;overflow-x:auto;padding:14px 0 2px;scrollbar-width:none}.model-tabs button{flex:0 0 auto;border:1px solid #383838;background:#101010;color:#bbb;border-radius:8px;padding:9px 14px;font-weight:650;cursor:pointer}.model-tabs button.active{background:#f2f2f2;color:#090909;border-color:#f2f2f2}.model-controls{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:16px 0}.model-controls label{display:grid;gap:6px;color:#aaa;font-size:11px}.model-controls select,.model-controls input{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.lambda-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:14px 0}.lambda{display:grid;gap:5px;background:#1b1b1b;border:1px solid #303030;border-radius:10px;padding:13px}.lambda span,.lambda small{color:#aaa;font-size:11px}.lambda b{font-size:26px}.result-heading{font-size:13px;margin:20px 0 9px}.prob-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.probability{display:flex;justify-content:space-between;align-items:center;gap:8px;background:#1b1b1b;border:1px solid #303030;border-radius:8px;padding:11px}.probability span{font-size:11px;color:#bbb}.probability b{font-size:14px}.footer{border-top:1px solid #303030;padding:20px 0 35px;color:#777;font-size:11px}.muted{line-height:1.6}@media(max-width:700px){.table-search-main{grid-template-columns:1fr}.table-filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.table-filters button{width:100%}.league-table table{min-width:700px}.topinner,.shell{padding:0 13px}.span8,.span4,.span6{grid-column:span 12}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.compgrid{grid-template-columns:repeat(2,minmax(0,1fr))}.hero{padding-top:23px}.card{padding:13px}.topinner{height:58px}.cardhead{align-items:flex-start;flex-wrap:wrap}.model-controls{grid-template-columns:repeat(2,minmax(0,1fr))}.prob-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.lambda-grid{grid-template-columns:1fr}}
      /* FOOTBALL visual refresh */
      body{background:#080808;color:#f4f4f4;letter-spacing:-.01em}
      .app{background:radial-gradient(ellipse at 50% -18%,#242424 0%,#101010 34%,#080808 72%)}
      .top{background:rgba(8,8,8,.88);border-bottom:1px solid #292929}
      .topinner{height:72px}
      .brand{font-size:21px;letter-spacing:-1.2px}
      .brand span{color:#777}
      .season{background:#171717;border-color:#3b3b3b;color:#d5d5d5;font-size:10px;letter-spacing:1.2px;font-weight:750}
      .shell{max-width:1260px}
      .hero{position:relative;overflow:hidden;padding:48px 0 34px;border-bottom:1px solid #252525}
      .hero:after{content:"";position:absolute;right:2%;top:12px;width:min(35vw,330px);height:190px;border:1px solid #292929;border-radius:50%;transform:rotate(-24deg);box-shadow:0 0 0 22px #ffffff03,0 0 0 46px #ffffff02;pointer-events:none}
      .eyebrow{display:inline-flex;align-items:center;gap:9px;color:#c4c4c4;letter-spacing:2.3px;font-size:9px}
      .eyebrow:before{content:"";width:18px;height:1px;background:#eee}
      .hero h1{font-size:clamp(38px,6.2vw,66px);line-height:.99;letter-spacing:-3.2px;font-weight:820;margin:16px 0 13px;max-width:760px}
      .hero p{font-size:14px;color:#a5a5a5;max-width:520px;line-height:1.8}
      .nav{position:sticky;top:72px;z-index:4;margin:0 -18px;padding:13px 18px 15px;background:linear-gradient(180deg,#0b0b0bf5,#0b0b0be8);backdrop-filter:blur(12px);border-bottom:1px solid #242424;gap:6px}
      .nav button{border-radius:6px;border-color:transparent;background:transparent;padding:9px 14px;color:#888;font-size:12px;transition:background .18s,color .18s}
      .nav button:hover{color:#fff;background:#1a1a1a}
      .nav button.active{background:#ededed;color:#080808;border-color:#ededed;font-weight:750}
      .grid{gap:15px;padding-top:18px}
      .card{background:linear-gradient(145deg,#171717,#111);border:1px solid #303030;border-radius:12px;padding:19px;box-shadow:0 12px 36px #0003}
      .card h2{font-size:15px;letter-spacing:-.3px;font-weight:750}
      .cardhead{margin-bottom:16px}
      .pill{background:#202020;border-color:#3c3c3c;color:#ddd;font-size:10px;letter-spacing:.8px;text-transform:uppercase}
      .stats{gap:10px}
      .stat{background:linear-gradient(145deg,#202020,#171717);border:1px solid #343434;border-radius:9px;padding:14px}
      .stat b{font-size:26px;letter-spacing:-1.3px;font-weight:780}
      .stat span{display:block;margin-top:2px;font-size:10px;letter-spacing:.3px;color:#999}
      .comp{transition:transform .18s,border-color .18s;background:#1b1b1b}
      .comp:hover{transform:translateY(-2px);border-color:#777}
      .comp span{font-size:12px;color:#eee;font-weight:650}
      .comp b{color:#999;font-size:10px;letter-spacing:.4px}
      .table-search,.match-search{background:#101010;border-color:#303030;border-radius:9px;padding:13px}
      input,select{outline:none;transition:border-color .18s,background .18s}
      input:focus,select:focus{border-color:#888!important;box-shadow:0 0 0 2px #ffffff0d}
      .tablewrap{border:1px solid #2c2c2c;border-radius:9px}
      table{border-collapse:separate;border-spacing:0;min-width:690px}
      thead{background:#1c1c1c}
      th{position:sticky;top:0;background:#1b1b1b;color:#aaa;font-size:9px;letter-spacing:1px;padding:12px 9px}
      td{padding:12px 9px;color:#d4d4d4;font-size:11px}
      tbody tr{background:#141414;transition:background .15s}
      tbody tr:nth-child(even){background:#171717}
      tbody tr:hover{background:#222}
      tbody tr:last-child td{border-bottom:0}
      .team{color:#f2f2f2;font-weight:700}
      .team-average-grid .stat{min-width:0;overflow:hidden}.team-average-grid .stat b{font-variant-numeric:tabular-nums;line-height:1.15;overflow-wrap:anywhere}.team-average-grid .stat span{display:block;line-height:1.35;white-space:normal;overflow-wrap:anywhere;word-break:normal;min-height:2.7em}.team-directory-table th{white-space:normal;line-height:1.25;min-width:76px;max-width:110px}.team-directory-table th:first-child,.team-directory-table td:first-child{position:sticky;left:0;background:#171717;z-index:1}.team-directory-table th:first-child{z-index:2}@media(max-width:700px){.team-average-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.team-average-grid .stat{padding:10px}.team-average-grid .stat b{font-size:21px}.team-average-grid .stat span{font-size:10px;min-height:2.8em}.team-directory-table table{min-width:1040px}.team-directory-table th{font-size:9px;padding:9px 7px}}
      .team-identity{display:inline-flex;align-items:center;gap:9px;min-width:0}.team-crest{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 27px;width:27px;height:27px;border-radius:50%;background:#292929;color:#eee;font-size:8px;font-weight:800;letter-spacing:.2px;overflow:hidden}.team-crest img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;padding:2px;background:#f4f4f4;border-radius:50%}.team-identity-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.matchscore .team-identity{justify-content:center}.matchscore .team-crest{width:34px;height:34px;flex-basis:34px}.matchscore .team-identity-name{white-space:normal}@media(max-width:700px){.team-crest{width:24px;height:24px;flex-basis:24px}.team-identity{gap:6px}}
      .position{color:#fff}
      .matchopen{background:#202020;border-color:#494949;color:#eee;padding:7px 11px;transition:background .15s,border-color .15s}
      .matchopen:hover{background:#303030;border-color:#777}
      .matchdetail{background:#111;border-color:#414141;border-radius:10px;padding:17px}
      .matchscore{padding:12px 0}
      .matchscore b{font-size:25px;letter-spacing:-1px}
      .model-controls label{color:#b5b5b5;font-weight:600}
      .lambda{background:linear-gradient(135deg,#242424,#171717);border-color:#3b3b3b}
      .lambda b{font-size:31px;letter-spacing:-1px}
      .probability{background:#1a1a1a;border-color:#353535;padding:13px}
      .probability b{font-size:15px;color:#f4f4f4;font-variant-numeric:tabular-nums}
      .probability span{color:#aaa}
      .result-heading{font-size:11px;text-transform:uppercase;letter-spacing:1.2px;color:#aaa;margin-top:23px}
      .notice{background:#1c1c1c;border-color:#383838}
      .footer{margin-top:8px;color:#666;letter-spacing:.7px}
      @media(max-width:700px){
        .topinner{height:60px}
        .nav{top:60px;margin:0 -13px;padding:10px 13px 12px}
        .nav button{padding:8px 11px;font-size:11px}
        .hero{padding:34px 0 25px}
        .hero h1{font-size:clamp(38px,11vw,54px);letter-spacing:-2.2px}
        .hero:after{right:-100px;top:5px;width:230px;height:150px;opacity:.5}
        .card{padding:14px}
        .stat{padding:12px}
        .stat b{font-size:23px}
        .tablewrap{margin-left:-1px;margin-right:-1px}
        .table-filters{grid-template-columns:repeat(2,minmax(0,1fr))}
        .search-dates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
        .search-dates button{grid-column:1/-1}
        .matchscore{font-size:11px}
        .matchscore b{font-size:21px}
      }
      .team-identity{display:inline-flex;align-items:center;gap:9px;min-width:0}.team-crest{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 27px;width:27px;height:27px;border-radius:50%;background:#292929;color:#eee;font-size:8px;font-weight:800;letter-spacing:.2px;overflow:hidden}.team-crest img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;padding:2px;background:#f4f4f4;border-radius:50%}.team-identity-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.matchscore .team-identity{justify-content:center}.matchscore .team-crest{width:34px;height:34px;flex-basis:34px}.matchscore .team-identity-name{white-space:normal}@media(max-width:700px){.team-crest{width:24px;height:24px;flex-basis:24px}.team-identity{gap:6px}}
          /* Model report redesign: restrained, readable, mobile-first */
      .prediction-dashboard{padding:16px;background:#0b0b0b;border:1px solid #333;border-radius:12px}
      .model-score-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
      .model-score-row{display:flex;justify-content:space-between;gap:12px;padding:11px 13px;background:#191919;border:1px solid #303030;border-radius:8px;font-size:13px}
      .model-score-row span{font-variant-numeric:tabular-nums;color:#eee}
      .prediction-dashboard .result-heading{margin:20px 0 10px;font-size:13px}
      @media(max-width:600px){.prediction-dashboard{padding:11px}.prediction-dashboard .model-metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.model-score-grid{grid-template-columns:1fr}}
      .model-report{grid-column:span 12;overflow:hidden;background:#101010;border:1px solid #343434;border-radius:14px}
      .model-report-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:23px 24px;border-bottom:1px solid #303030;background:linear-gradient(120deg,#1c1c1c,#111)}
      .model-kicker{font-size:9px;letter-spacing:2px;color:#999;font-weight:800}
      .model-report-head h2{font-size:25px;letter-spacing:-.8px;margin:8px 0 4px}
      .model-report-head p,.model-section-title p{font-size:11px;color:#999;margin:0;line-height:1.6}
      .model-status{flex:0 0 auto;border:1px solid #444;border-radius:30px;padding:7px 10px;color:#ccc;font-size:9px;letter-spacing:.5px;text-transform:uppercase}
      .model-report-body{padding:22px 24px}
      .model-section{margin-bottom:24px}
      .model-section-bottom{margin-bottom:18px}
      .model-section-title{display:flex;align-items:flex-start;gap:12px;margin-bottom:15px}
      .model-section-title>span{font-size:10px;color:#777;font-weight:800;padding-top:3px}
      .model-section-title h3{font-size:14px;margin:0 0 4px;letter-spacing:-.2px}
      .model-metric-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}
      .model-metric{min-width:0;padding:10px;background:#181818;border:1px solid #303030;border-radius:8px}
      .model-metric-primary{background:#202020;border-color:#505050}
      .model-metric span,.model-metric small{display:block;color:#aaa;font-size:10px;line-height:1.45}
      .model-metric strong{display:block;font-size:20px;letter-spacing:-.6px;font-variant-numeric:tabular-nums;margin:5px 0 3px;color:#f5f5f5}
      .model-metric small{color:#777}
      .model-empty{padding:17px;background:#181818;border:1px dashed #454545;border-radius:9px}
      .model-empty strong{font-size:13px}
      .model-empty p{font-size:11px;line-height:1.7;color:#999;margin:6px 0 0}
      .model-coverage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border:1px solid #303030;border-radius:9px;overflow:hidden}
      .model-coverage>div{padding:15px;background:#171717;min-width:0}
      .model-coverage>div+div{border-left:1px solid #303030}
      .model-coverage strong,.model-coverage span{display:block;overflow-wrap:anywhere}
      .model-coverage strong{font-size:17px;letter-spacing:-.4px;margin-bottom:5px}
      .model-coverage span{font-size:10px;color:#999;line-height:1.5}
      .model-disclaimer{margin:0;padding-top:14px;border-top:1px solid #292929;color:#858585;font-size:10px;line-height:1.7}
      @media(max-width:700px){.model-report-head{padding:18px 15px;display:block}.model-report-head h2{font-size:22px}.model-status{display:inline-flex;margin-top:12px}.model-report-body{padding:17px 14px}.model-metric-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.model-metric{padding:9px}.model-metric strong{font-size:18px}.model-coverage{grid-template-columns:1fr}.model-coverage>div+div{border-left:0;border-top:1px solid #303030}.model-coverage>div{padding:12px;display:flex;justify-content:space-between;gap:12px;align-items:center}.model-coverage strong{margin:0}.model-coverage span{text-align:right;max-width:55%}}
      `}
    
</style>
  </main>;
}

function TeamLabel({name,logo}:{name:string;logo?:string}) { const initials=String(name).trim().split(/\s+/).slice(0,2).map(part=>part[0]||"").join("").toUpperCase(); return <span className="team-identity"><span className="team-crest">{initials}{logo&&<img src={logo} alt="" loading="lazy" onError={e=>{e.currentTarget.style.display="none";}}/>}</span><span className="team-identity-name">{name}</span></span>; }


function Stat({value,label}:{value:unknown;label:string}) { return <div className="stat"><b>{value as any}</b><span>{label}</span></div>; }
function Probability({label,value}:{label:string;value:number}) { return <div className="probability"><span>{label}</span><b>{pct(value)}</b></div>; }
function ModelReport({grid,lambdaHome,lambdaAway,outcomeOverride,modelName,sampleCount,historical}:{grid:number[][]|null;lambdaHome:number;lambdaAway:number;outcomeOverride?:{home:number;draw:number;away:number};modelName:string;sampleCount:number;historical:null|{label:string;accuracy?:number;brier?:number;logLoss?:number;ece?:number;tested:number}}) {
  const metrics = historical && historical.tested > 0 && historical.accuracy !== undefined;
  return <section className="model-report span12">
    <header className="model-report-head">
      <div><span className="model-kicker">MODEL LAB / VALIDATION</span><h2>{modelName}</h2><p>Historical performance and statistical reliability</p></div>
      <span className="model-status">{metrics ? "Validation available" : "Awaiting validation"}</span>
    </header>
    <div className="model-report-body">
      {grid && lambdaHome > 0 && lambdaAway > 0 && <section className="model-section prediction-dashboard">
        <div className="model-section-title"><span>01</span><div><h3>Model probability breakdown</h3><p>Statistical goal and score distributions from the selected model inputs.</p></div></div>
        {(() => { const p=probabilities(grid); const rows=grid.flatMap((r,h)=>r.map((v,a)=>({h,a,v}))).sort((a,b)=>b.v-a.v).slice(0,10); return <>
          <div className="model-metric-grid">
            <div className="model-metric model-metric-primary"><span>Expected home goals</span><strong>{lambdaHome.toFixed(2)}</strong></div>
            <div className="model-metric"><span>Expected away goals</span><strong>{lambdaAway.toFixed(2)}</strong></div>
            <div className="model-metric"><span>Expected total goals</span><strong>{(lambdaHome+lambdaAway).toFixed(2)}</strong></div>
            <div className="model-metric"><span>Most likely score</span><strong>{rows[0] ? rows[0].h+"–"+rows[0].a : "—"}</strong></div>
          </div>
          <h3 className="result-heading">1X2 outcome distribution</h3>
          <div className="model-metric-grid">
            <div className="model-metric"><span>Home win</span><strong>{pct(outcomeOverride?.home ?? p.home)}</strong></div>
            <div className="model-metric"><span>Draw</span><strong>{pct(outcomeOverride?.draw ?? p.draw)}</strong></div>
            <div className="model-metric"><span>Away win</span><strong>{pct(outcomeOverride?.away ?? p.away)}</strong></div>
            <div className="model-metric"><span>At least one team scores</span><strong>{pct(p.atLeastOneScores)}</strong></div>
          </div>
          <h3 className="result-heading">Total-goal distribution</h3>
          <div className="model-metric-grid">
            <div className="model-metric"><span>Over 1.5 goals</span><strong>{pct(p.over15)}</strong></div>
            <div className="model-metric"><span>Under 1.5 goals</span><strong>{pct(p.under15)}</strong></div>
            <div className="model-metric"><span>Over 2.5 goals</span><strong>{pct(p.over25)}</strong></div>
            <div className="model-metric"><span>Under 2.5 goals</span><strong>{pct(p.under25)}</strong></div>
            <div className="model-metric"><span>Over 3.5 goals</span><strong>{pct(p.over35)}</strong></div>
            <div className="model-metric"><span>Under 3.5 goals</span><strong>{pct(p.under35)}</strong></div>
          </div>
          <h3 className="result-heading">Both teams to score</h3>
          <div className="model-metric-grid">
            <div className="model-metric"><span>Yes — both teams score</span><strong>{pct(p.bttsYes)}</strong></div>
            <div className="model-metric"><span>No — at least one team does not score</span><strong>{pct(p.bttsNo)}</strong></div>
          </div>
          <h3 className="result-heading">Team scoring distribution</h3>
          <div className="model-metric-grid">
            <div className="model-metric"><span>Home scores 1+</span><strong>{pct(p.home05)}</strong><small>2+: {pct(p.home15)} · 3+: {pct(p.home3)}</small></div>
            <div className="model-metric"><span>Away scores 1+</span><strong>{pct(p.away05)}</strong><small>2+: {pct(p.away15)} · 3+: {pct(p.away3)}</small></div>
          </div>
          <h3 className="result-heading">Most probable exact scores</h3>
          <div className="model-score-grid">{rows.map(x=><div className="model-score-row" key={x.h+"-"+x.a}><strong>{x.h}–{x.a}</strong><span>{pct(x.v)}</span></div>)}</div>
        </>; })()}
      </section>}
      <section className="model-section">
        <div className="model-section-title"><span>01</span><div><h3>Evaluation summary</h3><p>Assess model quality using chronological, out-of-sample matches.</p></div></div>
        {metrics ? <div className="model-metric-grid">
          <div className="model-metric model-metric-primary"><span>1X2 classification accuracy</span><strong>{pct(historical!.accuracy!)}</strong><small>Correct outcomes across the test set</small></div>
          <div className="model-metric"><span>Multiclass Brier score</span><strong>{historical!.brier?.toFixed(4) ?? "—"}</strong><small>Lower is better</small></div>
          <div className="model-metric"><span>Log loss</span><strong>{historical!.logLoss?.toFixed(4) ?? "—"}</strong><small>Lower is better</small></div>
          <div className="model-metric"><span>Expected calibration error</span><strong>{historical!.ece !== undefined ? pct(historical!.ece) : "—"}</strong><small>Lower is better</small></div>
        </div> : <div className="model-empty"><strong>No validated results yet</strong><p>This model does not currently have a separately recorded chronological backtest. An unvalidated model output should not be treated as evidence of accuracy.</p></div>}
      </section>
      <section className="model-section model-section-bottom">
        <div className="model-section-title"><span>02</span><div><h3>Data coverage</h3><p>Historical observations available to the model.</p></div></div>
        <div className="model-coverage">
          <div><strong>{sampleCount.toLocaleString()}</strong><span>Relevant historical team matches</span></div>
          <div><strong>{metrics ? historical!.tested.toLocaleString() : "Not tested"}</strong><span>Out-of-sample evaluation matches</span></div>
          <div><strong>{historical?.label ?? "Not available"}</strong><span>Validation method</span></div>
        </div>
      </section>
      <p className="model-disclaimer">Educational model evaluation only. Reliable assessment requires a time-ordered holdout set, adequate sample size, comparison with a simple baseline, and regular recalibration. A successful build or a model-generated estimate does not establish predictive accuracy.</p>
    </div>
  </section>;
}
