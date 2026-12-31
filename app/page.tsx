"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Row = Record<string, any> & { $id: string };
type Tab = "overview" | "leagues" | "teams" | "fixtures" | "models" | "manual";
const ENDPOINT = "https://sgp.cloud.appwrite.io/v1";
const PROJECT = "6b320dfa00059300888a";
const DB = "6b320eaf0007e1c5e91a";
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

async function fetchRows(table: string, queries: string[] = [], all = false): Promise<{ rows: Row[]; total: number }> {
  const collected: Row[] = [];
  let total = 0;
  for (let offset = 0; ; offset += 100) {
    const url = new URL(`${ENDPOINT}/tablesdb/${DB}/tables/${table}/rows`);
    [...queries, JSON.stringify({ method: "limit", values: [100] }), JSON.stringify({ method: "offset", values: [offset] })]
      .forEach(q => url.searchParams.append("queries[]", q));
    const response = await fetch(url.toString(), { headers: { "X-Appwrite-Project": PROJECT, "X-Appwrite-Response-Format": "2.8.0" }, cache: "no-store" });
    if (!response.ok) throw new Error(`${table}: HTTP ${response.status} — ${(await response.text()).slice(0, 160)}`);
    const data = await response.json();
    const batch: Row[] = data.rows ?? [];
    total = Number(data.total ?? batch.length);
    collected.push(...batch);
    if (!all || !batch.length || collected.length >= total) break;
  }
  return { rows: collected, total };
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
 let t=0,hp=0,d=0,ap=0,bt=0,o15=0,o25=0,o35=0,h05=0,h15=0,a05=0,a15=0;
 grid.forEach((r,h)=>r.forEach((p,a)=>{t+=p;if(h>a)hp+=p;else if(h===a)d+=p;else ap+=p;if(h&&a)bt+=p;if(h+a>=2)o15+=p;if(h+a>=3)o25+=p;if(h+a>=4)o35+=p;if(h>=1)h05+=p;if(h>=2)h15+=p;if(a>=1)a05+=p;if(a>=2)a15+=p;}));
 const q=(v:number)=>t?v/t:0;
 return {home:q(hp),draw:q(d),away:q(ap),bttsYes:q(bt),bttsNo:q(t-bt),over15:q(o15),under15:q(t-o15),over25:q(o25),under25:q(t-o25),over35:q(o35),under35:q(t-o35),home05:q(h05),homeUnder05:q(t-h05),home15:q(h15),homeUnder15:q(t-h15),away05:q(a05),awayUnder05:q(t-a05),away15:q(a15),awayUnder15:q(t-a15)};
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
  const [status,setStatus]=useState("Connecting to Appwrite…");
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
  const calculatorLeagueAverages=useMemo(()=>{const sum=(k:string)=>calculatorLeagueTeamStats.reduce((v,x)=>v+n(x[k]),0);const hp=sum("home_played"),ap=sum("away_played"),hg=sum("home_goals_for"),ag=sum("away_goals_for"),hxg=sum("home_xg"),axg=sum("away_xg");return {homePlayed:hp,awayPlayed:ap,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0,homeXg:hp?hxg/hp:0,awayXg:ap?axg/ap:0};},[calculatorLeagueTeamStats]);
  const calculatorTeamNames=useMemo(()=>Object.fromEntries(allTeams.filter(t=>String(t.competition_id)===calculatorLeagueId).map(t=>[String(t.$id),t.name||t.short_name||t.$id])),[allTeams,calculatorLeagueId]);
  const modelLeagueAverages=useMemo(()=>{const sum=(k:string)=>modelLeagueTeamStats.reduce((v,x)=>v+n(x[k]),0);const hp=sum("home_played"),ap=sum("away_played"),hg=sum("home_goals_for"),ag=sum("away_goals_for");return {homePlayed:hp,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0};},[modelLeagueTeamStats]);
  const allTeamNames=useMemo(()=>Object.fromEntries(allTeams.map(t=>[t.$id,t.name||t.short_name||t.$id])),[allTeams]);
  const directoryRows=useMemo<Array<Row & {team?:Row}>>(()=>allTeamStats.map(s=>({...s,team:allTeams.find(t=>String(t.$id)===String(s.team_id))})).filter((s):s is Row & {team:Row}=>Boolean(s.team)),[allTeamStats,allTeams]);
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
  const leagueAverages=useMemo(()=>{const s=(k:string)=>teamStats.reduce((v,x)=>v+n(x[k]),0);const hp=s("home_played"),ap=s("away_played"),hg=s("home_goals_for"),ag=s("away_goals_for"),hxg=s("home_xg"),axg=s("away_xg");return {homePlayed:hp,home:hp?hg/hp:0,away:ap?ag/ap:0,overall:hp?(hg+ag)/hp:0,homeXg:hp?hxg/hp:0,awayXg:ap?axg/ap:0};},[teamStats]);
  const homeTeam=calculatorLeagueTeamStats.find(x=>String(x.team_id)===homeTeamId),awayTeam=calculatorLeagueTeamStats.find(x=>String(x.team_id)===awayTeamId);
  const rate=(r:Row|undefined,f:string,p:string)=>!r||!n(r[p])||r[f]===null||r[f]===undefined||r[f]===""?null:n(r[f])/n(r[p]);
  // xG is optional provider data. Keep the xG option, but fall back to real goals
  // whenever this competition/team pair does not have a complete xG/xGA sample.
  const xgAvailable=Boolean(homeTeam&&awayTeam&&calculatorLeagueAverages.homeXg>0&&calculatorLeagueAverages.awayXg>0&&rate(homeTeam,"home_xg","home_played")!==null&&rate(homeTeam,"home_xga","home_played")!==null&&rate(awayTeam,"away_xg","away_played")!==null&&rate(awayTeam,"away_xga","away_played")!==null);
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
      setTeams(t.rows); setTeamStats(ts.rows);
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
        setAllTeams(globalTeams.rows); setAllTeamStats(globalStats.rows);
        if(globalStats.rows.length)setDirectoryTeamId(String(globalStats.rows[0].team_id));
        const sorted=c.rows.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
        setCompetitions(sorted); setMatchesTotal(m.total);
        if(sorted.length){const defaultCompetitionId=String(sorted[0].$id);setSelected(defaultCompetitionId);setModelLeagueId(defaultCompetitionId);setCalculatorLeagueId(defaultCompetitionId);setStatus(`Connected · ${sorted.length} competitions · ${m.total.toLocaleString()} match records`);}
        else setStatus("No 2026/27 competitions found.");
      } catch(e) { setStatus("Data connection failed."); setError(e instanceof Error?e.message:"Appwrite connection failed."); }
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

  const tabs: {id:Tab;label:string}[]=[{id:"overview",label:"Overview"},{id:"leagues",label:"Leagues"},{id:"teams",label:"Teams"},{id:"fixtures",label:"Fixtures & results"},{id:"models",label:"Model lab"},{id:"manual",label:"Manual data"}];
  return <main className="app">
    <header className="top"><div className="topinner"><div className="brand">FOOTBALL<span>.</span></div><div className="season">SEASON 2026/27</div></div></header>
    <div className="shell">
      <section className="hero"><div className="eyebrow">Football data & statistical models</div><h1>See the game<br/>through numbers.</h1><p>League standings, team performance, fixtures and transparent statistical modelling for the 2026/27 season.</p></section>
      <nav className="nav">{tabs.map(t=><button key={t.id} className={tab===t.id?"active":""} onClick={()=>setTab(t.id)}>{t.label}</button>)}</nav>
      {error&&<div className="notice error">{error}</div>}
      {tab==="manual"&&<section className="grid">
        <div className="card span12">
          <div className="cardhead"><h2>Manual data entry</h2><span className="pill">Saved to Appwrite</span></div>
          <p className="muted">Add a 2026/27 fixture or result directly to the existing matches table. Use the exact Appwrite IDs for the competition and both teams. This does not call PitchAPI.</p>
          <form onSubmit={async e=>{
            e.preventDefault();
            setManualSaving(true);setManualMessage("");
            const completed=manualStatus==="finished";
            const hs=manualHomeScore.trim(),as=manualAwayScore.trim();
            if(!manualCompetitionId.trim()||!manualHomeTeamId.trim()||!manualAwayTeamId.trim()||manualHomeTeamId.trim()===manualAwayTeamId.trim()||!manualKickoff){
              setManualMessage("Enter a competition ID, two different team IDs and a kickoff date.");
              setManualSaving(false);return;
            }
            if(completed&&(!/^\\d+$/.test(hs)||!/^\\d+$/.test(as))){
              setManualMessage("For a finished match, enter both scores as whole numbers (including 0).");
              setManualSaving(false);return;
            }
            const rowId="manual_"+Date.now().toString(36);
            const payload={rowId,data:{competition_id:manualCompetitionId.trim(),season:SEASON,home_team_id:manualHomeTeamId.trim(),away_team_id:manualAwayTeamId.trim(),kickoff_at:new Date(manualKickoff).toISOString(),status:manualStatus,home_score:completed?Number(hs):null,away_score:completed?Number(as):null}};
            try{
              const response=await fetch(`${ENDPOINT}/tablesdb/${DB}/tables/matches/rows`,{method:"POST",headers:{"Content-Type":"application/json","X-Appwrite-Project":PROJECT,"X-Appwrite-Response-Format":"2.8.0"},body:JSON.stringify(payload)});
              if(!response.ok){const detail=(await response.text()).slice(0,220);throw new Error(`Save failed · HTTP ${response.status} · ${detail}`);}
              setManualMessage("Saved successfully to Appwrite. Refresh the Fixtures & results tab to load the new row.");
              setManualHomeScore("");setManualAwayScore("");
            }catch(err){setManualMessage(err instanceof Error?err.message:"Could not save this match.");}
            finally{setManualSaving(false);}
          }}>
            <div className="model-controls">
              <label>Competition ID<input required value={manualCompetitionId} onChange={e=>setManualCompetitionId(e.target.value)} placeholder="Paste Appwrite competition $id"/></label>
              <label>Home team ID<input required value={manualHomeTeamId} onChange={e=>setManualHomeTeamId(e.target.value)} placeholder="Paste home team $id"/></label>
              <label>Away team ID<input required value={manualAwayTeamId} onChange={e=>setManualAwayTeamId(e.target.value)} placeholder="Paste away team $id"/></label>
              <label>Kickoff date and time<input required type="datetime-local" value={manualKickoff} onChange={e=>setManualKickoff(e.target.value)}/></label>
              <label>Match status<select value={manualStatus} onChange={e=>setManualStatus(e.target.value)}><option value="scheduled">Scheduled</option><option value="live">Live</option><option value="finished">Finished</option><option value="postponed">Postponed</option><option value="cancelled">Cancelled</option></select></label>
              <label>Home score<input type="number" min="0" step="1" value={manualHomeScore} onChange={e=>setManualHomeScore(e.target.value)} disabled={manualStatus!=="finished"} placeholder="Finished matches only"/></label>
              <label>Away score<input type="number" min="0" step="1" value={manualAwayScore} onChange={e=>setManualAwayScore(e.target.value)} disabled={manualStatus!=="finished"} placeholder="Finished matches only"/></label>
            </div>
            <button className="primary" type="submit" disabled={manualSaving}>{manualSaving?"Saving…":"Save match to Appwrite"}</button>
          </form>
          {manualMessage&&<div className="notice" role="status" style={{marginTop:12}}>{manualMessage}</div>}
          <p className="small">If saving returns HTTP 401 or 403, the matches table does not permit public row creation. If it returns HTTP 402, the Appwrite project has a billing/usage restriction. Do not paste API keys or secrets into this form.</p>
        </div>
      </section>}
      {tab==="overview"&&<section className="grid">
        <div className="card span8"><div className="cardhead"><h2>Competition overview</h2><span className="pill">2026/27</span></div><div className="stats"><Stat value={competitions.length||"—"} label="Competitions"/><Stat value={matchesTotal?matchesTotal.toLocaleString():"—"} label="Matches recorded"/><Stat value={teamStats.length||"—"} label="Team stat rows loaded"/><Stat value={busy?"Updating":"Connected"} label="Connection"/></div><p className="small">Match totals are read directly from Appwrite. Detailed data loads for the selected competition.</p></div>
        <div className="card span4"><div className="cardhead"><h2>Data connection</h2><span className="pill">Read-only status</span></div><p className="muted">{status}</p><div className="notice">Read-only connection to public Appwrite tables. No data is modified.</div></div>
        <div className="card span12"><div className="cardhead"><h2>Competitions</h2><span className="small">{competitions.length} connected</span></div><div className="stats compgrid">{competitions.map(c=><button className="stat comp" key={c.$id} onClick={()=>{setSelected(c.$id);setTab("leagues");}}><span>{c.name}</span><b>Open →</b></button>)}</div></div>
        <div className="card span6"><h2>What this site tracks</h2><p className="muted">Home and away goals, goals conceded, expected goals (xG), standings, form, scoring patterns and team performance.</p></div>
        <div className="card span6"><h2>Model methodology</h2><p className="muted">Poisson goal distributions and Dixon–Coles low-score adjustment, with transparent inputs, uncertainty and validation.</p></div>
      </section>}
      {tab==="leagues"&&<section className="card"><div className="cardhead"><h2>League tables</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div>
        <p className="small">{selectedName} · {busy?"Loading…":filteredStandings.length+" of "+standings.length+" clubs shown"}</p>
        <div className="table-search"><div className="table-search-main"><input aria-label="Search league table" type="search" placeholder="Search club, points, goals, form…" value={tableSearch} onChange={e=>setTableSearch(e.target.value)}/><select aria-label="Sort league table" value={tableSort} onChange={e=>setTableSort(e.target.value)}><option value="points">Sort: Points</option><option value="gd">Sort: Goal difference</option><option value="gf">Sort: Goals scored</option><option value="played">Sort: Played</option><option value="ppg">Sort: Points per game</option><option value="name">Sort: Club name</option></select></div>
        <div className="table-filters"><label>Minimum points<input type="number" min="0" placeholder="Any" value={tableMinPoints} onChange={e=>setTableMinPoints(e.target.value)}/></label><label>Minimum goal difference<input type="number" placeholder="Any" value={tableMinGD} onChange={e=>setTableMinGD(e.target.value)}/></label><label>Quick view<select value={tableView} onChange={e=>setTableView(e.target.value)}><option value="all">All clubs</option><option value="top4">Top 4</option><option value="top6">Top 6</option><option value="topHalf">Top half</option><option value="bottom5">Bottom 5</option></select></label><button className="matchopen" onClick={()=>{setTableSearch("");setTableSort("points");setTableView("all");setTableMinPoints("");setTableMinGD("");}}>Reset</button></div></div>
        <div className="tablewrap league-table"><table><thead><tr>{["Pos","Club","P","W","D","L","GF","GA","GD","Pts","PPG","Form"].map((x,i)=><th className={i>1?"num":""} key={x}>{x}</th>)}</tr></thead><tbody>{filteredStandings.length?filteredStandings.map(x=><tr key={x.$id}><td className="position">{standings.findIndex(y=>y.$id===x.$id)+1}</td><td className="team"><TeamLabel name={teamNames[x.team_id]||x.team_id} logo={teamById[x.team_id]?.image_url}/></td>{["played","won","drawn","lost","goals_for","goals_against","goal_difference","points"].map(k=><td className="num" key={k}>{fmt(x[k])}</td>)}<td className="num">{n(x.played)?(n(x.points)/n(x.played)).toFixed(2):"—"}</td><td className="form-cell">{fmt(x.form)}</td></tr>):<tr><td colSpan={12} className="muted">No clubs match these search filters.</td></tr>}</tbody></table></div><p className="small table-footnote">PPG = points per game. Form is shown only when supplied by the standings data. Sorting does not change the official position.</p></section>}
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
      {tab==="models"&&<section className="grid">
        <div className="card span12"><div className="cardhead"><h2>League analysis</h2><label className="small">Competition <select aria-label="Select league for model statistics" value={modelLeagueId} onChange={e=>setModelLeagueId(e.target.value)}><option value="">Select a competition</option>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></label></div><h3 className="result-heading">{modelLeagueName} · goal averages</h3><div className="stats"><Stat value={modelLeagueAverages.overall.toFixed(2)} label="Overall goals / match"/><Stat value={modelLeagueAverages.home.toFixed(2)} label="Home goals / match"/><Stat value={modelLeagueAverages.away.toFixed(2)} label="Away goals / match"/><Stat value={modelLeagueAverages.homePlayed.toFixed(0)} label="Home matches represented"/></div><p className="small">2026/27 averages from stored team-season totals. This selector filters the descriptive league analysis below; it does not change calculator inputs.</p></div>
        <div className="card span12"><h2>Team home / away scoring and conceding · {modelLeagueName}</h2><div className="tablewrap"><table><thead><tr>{["Team","Home scored","Home conceded","Away scored","Away conceded","Home xG","Home xGA","Away xG","Away xGA"].map((v,i)=><th className={i?"num":""} key={v}>{v}</th>)}</tr></thead><tbody>{modelLeagueTeamStats.map(t=><tr key={t.$id}><td className="team">{teamNames[t.team_id]||allTeamNames[t.team_id]||t.team_id}</td>{[[t.home_goals_for,t.home_played],[t.home_goals_against,t.home_played],[t.away_goals_for,t.away_played],[t.away_goals_against,t.away_played],[t.home_xg,t.home_played],[t.home_xga,t.home_played],[t.away_xg,t.away_played],[t.away_xga,t.away_played]].map(([v,p],i)=><td className="num" key={i}>{v===null||v===undefined||v===""||!n(p)?"—":(n(v)/n(p)).toFixed(2)}</td>)}</tr>)}</tbody></table></div></div>
        <div className="card span12"><h2>Advanced Dixon–Coles calculator</h2><p className="small">Use team data or enter your own averages manually. Both modes calculate expected goals and the Dixon–Coles score distribution.</p><div className="cardhead"><h3 className="result-heading">Competition reference</h3><label className="small">Select competition <select aria-label="Select competition for calculator reference" value={calculatorLeagueId} onChange={e=>setCalculatorLeagueId(e.target.value)}><option value="">Select a competition</option>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></label></div><div className="stats"><Stat value={calculatorLeagueAverages.overall.toFixed(2)} label="Overall goals / match"/><Stat value={calculatorLeagueAverages.home.toFixed(2)} label="Home goals / match"/><Stat value={calculatorLeagueAverages.away.toFixed(2)} label="Away goals / match"/><Stat value={calculatorLeagueAverages.homePlayed.toFixed(0)} label="Home matches represented"/></div><p className="small">Reference figures for {calculatorLeagueName}. This competition controls the team list, league averages and completed-match sample used by the team-based calculator.</p><div className="model-controls"><label>Calculator mode<select value={calculatorMode} onChange={e=>setCalculatorMode(e.target.value)}><option value="teams">Team-based</option><option value="manual">Manual inputs</option></select></label>{calculatorMode==="teams"?<><label>Home team<select value={homeTeamId} onChange={e=>setHomeTeamId(e.target.value)}>{calculatorLeagueTeamStats.map(t=><option key={t.team_id} value={t.team_id}>{calculatorTeamNames[String(t.team_id)]||t.team_id}</option>)}</select></label><label>Away team<select value={awayTeamId} onChange={e=>setAwayTeamId(e.target.value)}>{calculatorLeagueTeamStats.map(t=><option key={t.team_id} value={t.team_id}>{calculatorTeamNames[String(t.team_id)]||t.team_id}</option>)}</select></label><label>Input data<select value={inputMode} onChange={e=>setInputMode(e.target.value)}><option value="goals">Goals scored / conceded</option><option value="xg">xG / xGA</option></select></label>{inputMode==="xg"&&!xgAvailable&&<p className="small">xG/xGA is not complete for these teams yet. The calculator is automatically using goals scored/conceded instead, so results remain available.</p>}</>:<><label>Home attack · goals or xG / match<input type="number" min="0.01" step="0.01" value={manualHomeAttack} onChange={e=>setManualHomeAttack(e.target.value)}/></label><label>Away defence · goals or xGA conceded / match<input type="number" min="0.01" step="0.01" value={manualAwayDefence} onChange={e=>setManualAwayDefence(e.target.value)}/></label><label>Away attack · goals or xG / match<input type="number" min="0.01" step="0.01" value={manualAwayAttack} onChange={e=>setManualAwayAttack(e.target.value)}/></label><label>Home defence · goals or xGA conceded / match<input type="number" min="0.01" step="0.01" value={manualHomeDefence} onChange={e=>setManualHomeDefence(e.target.value)}/></label><label>League home average<input type="number" min="0.01" step="0.01" value={manualLeagueHome} onChange={e=>setManualLeagueHome(e.target.value)}/></label><label>League away average<input type="number" min="0.01" step="0.01" value={manualLeagueAway} onChange={e=>setManualLeagueAway(e.target.value)}/></label></>}<label>Low-score correction ρ<input type="number" min="-0.2" max="0.2" step="0.01" value={calculatorMode==="teams"&&fittedCalculator?fittedCalculator.rho.toFixed(3):rho} disabled={calculatorMode==="teams"&&Boolean(fittedCalculator)} onChange={e=>setRho(e.target.value)}/></label></div>
        {calculatorMode==="teams"&&homeTeamId===awayTeamId?<div className="notice">Select two different teams.</div>:!validModel?<div className="notice">Enter valid positive numbers in every manual field, or check that team data is available.</div>:<>
        {calculatorMode==="teams"&&effectiveInputMode==="goals"&&<p className="small">{fittedCalculator ? "Fitted Dixon–Coles parameters · "+fittedCalculator.observations+" completed matches · 180-day time-decay half-life · ρ "+fittedCalculator.rho.toFixed(3) : "Fitted model needs at least 30 valid completed matches; showing the team-rate fallback."}</p>}
        <div className="lambda-grid"><div className="lambda"><span>Home expected goals λ</span><b>{modelLambdaHome.toFixed(3)}</b><small>Home attack × away defence ÷ league home average</small></div><div className="lambda"><span>Away expected goals λ</span><b>{modelLambdaAway.toFixed(3)}</b><small>Away attack × home defence ÷ league away average</small></div></div>
        <h3 className="result-heading">1X2</h3><div className="stats"><Stat value={pct(dcModel!.home)} label="Home win"/><Stat value={pct(dcModel!.draw)} label="Draw"/><Stat value={pct(dcModel!.away)} label="Away win"/></div>
        <h3 className="result-heading">Total match goals</h3><div className="prob-grid"><Probability label="Over 1.5" value={dcModel!.over15}/><Probability label="Under 1.5" value={dcModel!.under15}/><Probability label="Over 2.5" value={dcModel!.over25}/><Probability label="Under 2.5" value={dcModel!.under25}/><Probability label="Over 3.5" value={dcModel!.over35}/><Probability label="Under 3.5" value={dcModel!.under35}/></div>
        <h3 className="result-heading">Both teams to score</h3><div className="prob-grid"><Probability label="BTTS Yes" value={dcModel!.bttsYes}/><Probability label="BTTS No" value={dcModel!.bttsNo}/></div>
        <h3 className="result-heading">Home team goals</h3><div className="prob-grid"><Probability label="Over 0.5" value={dcModel!.home05}/><Probability label="Under 0.5" value={dcModel!.homeUnder05}/><Probability label="Over 1.5" value={dcModel!.home15}/><Probability label="Under 1.5" value={dcModel!.homeUnder15}/></div>
        <h3 className="result-heading">Away team goals</h3><div className="prob-grid"><Probability label="Over 0.5" value={dcModel!.away05}/><Probability label="Under 0.5" value={dcModel!.awayUnder05}/><Probability label="Over 1.5" value={dcModel!.away15}/><Probability label="Under 1.5" value={dcModel!.awayUnder15}/></div></>}
        </div>
        <div className="card span12">
          <div className="cardhead"><h2>Football original goal model</h2><span className="pill">Shrinkage-adjusted Poisson</span></div>
          <p className="small">An independently designed model. It shrinks small-sample team attack and defence rates toward the selected league's home/away averages. Prior strength: 5 matches. Manual inputs are used directly.</p>
          {originalValid&&originalSummary&&originalGrid?<>
            <div className="lambda-grid"><div className="lambda"><span>Home expected goals</span><b>{originalLambdaHome.toFixed(3)}</b><small>Adjusted home attack × away defence ÷ league home rate</small></div><div className="lambda"><span>Away expected goals</span><b>{originalLambdaAway.toFixed(3)}</b><small>Adjusted away attack × home defence ÷ league away rate</small></div></div>
            <div className="stats"><Stat value={(originalLambdaHome+originalLambdaAway).toFixed(3)} label="Expected total goals"/><Stat value={pct(originalSummary.home)} label="Home win probability"/><Stat value={pct(originalSummary.draw)} label="Draw probability"/><Stat value={pct(originalSummary.away)} label="Away win probability"/></div>
            <h3 className="result-heading">Combined-goal probability distribution</h3>
            <p className="small">Probability of exactly this many total goals. The final band combines 7 or more goals.</p>
            <div className="prob-grid">{totalGoalBands.map((v,i)=><Probability key={i} label={i===7?"7+ goals":String(i)+" goals"} value={i===7?Math.max(0,1-totalGoalBands.slice(0,7).reduce((a,b)=>a+b,0)):v}/>)}</div>
            <h3 className="result-heading">Most likely scorelines</h3>
            <div className="prob-grid">{originalGrid.flatMap((row,h)=>row.map((p,a)=>({h,a,p}))).sort((a,b)=>b.p-a.p).slice(0,6).map(x=><Probability key={x.h+"-"+x.a} label={x.h+"–"+x.a} value={x.p}/>)}</div>
          </>:<div className="notice">Select a competition and two different teams with valid data, or enter valid manual inputs above.</div>}
          <p className="small">Formula: adjusted rate = league rate + [n/(n+5)] × (team rate − league rate). Expected goals = (adjusted attack × adjusted opposing defence) ÷ league scoring rate. This is a new heuristic, not a published standard. Its accuracy must be established through chronological out-of-sample testing.</p>
        </div>
        <div className="card span12">
          <div className="cardhead"><h2>Chronological model backtest</h2><span className="pill">Out-of-sample</span></div>
          <p className="small">Tests every competition with completed 2026/27 results. Each competition is fitted separately, and every forecast uses only earlier results from that same competition. Matches on the same UTC date are kept together to prevent same-day leakage.</p>
          <button className="matchopen" onClick={runChronologicalBacktest} disabled={backtestBusy}>{backtestBusy?"Running full-season test…":"Run all-competitions chronological backtest"}</button>
          {backtestError&&<div className="notice error" role="alert">{backtestError}</div>}
          {backtestResult&&<><div className="stats backtest-stats"><Stat value={backtestResult.tested.toLocaleString()} label="Test matches"/><Stat value={pct(backtestResult.accuracy)} label="1X2 accuracy"/><Stat value={backtestResult.brier.toFixed(3)} label="Mean 1X2 Brier score"/><Stat value={backtestResult.logLoss.toFixed(3)} label="Mean 1X2 log loss"/><Stat value={backtestResult.goalMae.toFixed(3)} label="Mean goals MAE"/><Stat value={backtestResult.rho.toFixed(3)} label="Mean fitted ρ"/><Stat value={backtestResult.rhoMin.toFixed(3)} label="Minimum fitted ρ"/><Stat value={backtestResult.rhoMax.toFixed(3)} label="Maximum fitted ρ"/><Stat value={backtestResult.rhoMeanAbs.toFixed(3)} label="Mean absolute ρ"/><Stat value={backtestResult.skipped.toLocaleString()} label="Skipped matches"/></div><h3 className="result-heading">League-average Poisson baseline · same test matches</h3><div className="stats backtest-stats"><Stat value={pct(backtestResult.baselineAccuracy)} label="League baseline 1X2 accuracy"/><Stat value={backtestResult.baselineBrier.toFixed(3)} label="League baseline Brier"/><Stat value={backtestResult.baselineLogLoss.toFixed(3)} label="League baseline log loss"/><Stat value={backtestResult.baselineGoalMae.toFixed(3)} label="League baseline goals MAE"/></div><h3 className="result-heading">Original Football model · five-match shrinkage</h3><div className="stats backtest-stats"><Stat value={pct(backtestResult.originalAccuracy)} label="Original model 1X2 accuracy"/><Stat value={backtestResult.originalBrier.toFixed(3)} label="Original model Brier"/><Stat value={backtestResult.originalLogLoss.toFixed(3)} label="Original model log loss"/><Stat value={backtestResult.originalGoalMae.toFixed(3)} label="Original model goals MAE"/></div><h3 className="result-heading">Team home/away Poisson baseline · two-match shrinkage</h3><div className="stats backtest-stats"><Stat value={pct(backtestResult.teamBaselineAccuracy)} label="Team baseline 1X2 accuracy"/><Stat value={backtestResult.teamBaselineBrier.toFixed(3)} label="Team baseline Brier"/><Stat value={backtestResult.teamBaselineLogLoss.toFixed(3)} label="Team baseline log loss"/><Stat value={backtestResult.teamBaselineGoalMae.toFixed(3)} label="Team baseline goals MAE"/></div><h3 className="result-heading">Confidence calibration · all four models</h3><p className="small">Predicted confidence is the largest of the three 1X2 probabilities. Observed accuracy is the share of correct outcomes within that confidence range. ECE is the count-weighted absolute gap; lower is better. All models use the same test matches. Empty ranges have no observations.</p><div className="stats"><Stat value={backtestResult.calibrationEce.toFixed(3)} label="Dixon–Coles ECE ↓"/><Stat value={backtestResult.baselineCalibrationEce.toFixed(3)} label="League Poisson ECE ↓"/><Stat value={backtestResult.teamBaselineCalibrationEce.toFixed(3)} label="Team Poisson ECE ↓"/><Stat value={backtestResult.originalCalibrationEce.toFixed(3)} label="Original model ECE ↓"/></div>{[{name:"Dixon–Coles",bins:backtestResult.calibrationBins},{name:"League-average Poisson",bins:backtestResult.baselineCalibrationBins},{name:"Team home/away Poisson",bins:backtestResult.teamBaselineCalibrationBins},{name:"Original Football model",bins:backtestResult.originalCalibrationBins}].map(model=><div key={model.name}><h4 className="result-heading">{model.name}</h4><div className="tablewrap"><table><thead><tr><th>Confidence range</th><th className="num">Matches</th><th className="num">Mean confidence</th><th className="num">Observed accuracy</th></tr></thead><tbody>{model.bins.map((b,i)=><tr key={i}><td>{Math.round(b.lower*100)}–{Math.round(b.upper*100)}%</td><td className="num">{b.count}</td><td className="num">{b.count?pct(b.meanConfidence):"—"}</td><td className="num">{b.count?pct(b.observedAccuracy):"—"}</td></tr>)}</tbody></table></div></div>)}<p className="small">Full-season chronological test window across eligible competitions: {escDate(backtestResult.testFrom)} to {escDate(backtestResult.testTo)}. Each competition starts testing after its first 30 completed results and expands its training history by kickoff-date batch. The Dixon–Coles fit uses exponential time-decay weighting (180-day half-life), jointly fitted attack/defence strengths, home advantage and constrained ρ. Minimum, maximum and mean absolute ρ help distinguish a genuinely near-zero correction from positive/negative cancellation. Baseline and model use exactly the same test fixtures. Calibration is measured out-of-sample only; do not tune calibration on this test window. Lower Brier, log loss, goal MAE and calibration ECE are better; higher accuracy is better.</p></>}
          <p className="small muted">This is a validation report, not a guarantee of future performance. If the season has too few completed fixtures, the test will report insufficient data rather than invent a score.</p>
        </div>
        <div className="card span12"><h2>Model notes</h2><p className="muted">The league home/away scoring averages form the baseline. Team attack and defence use the matching home/away splits. Dixon–Coles adjusts low scores (0–0, 0–1, 1–0, 1–1) with ρ. Results are educational estimates, not guarantees; ρ needs historical calibration and validation.</p></div>
      </section>}
      <footer className="footer">FOOTBALL · 2026/27 · Statistical information and educational modelling.</footer>
    </div>
    <style jsx global>{`
      *{box-sizing:border-box}body{margin:0;background:#090909;color:#f5f5f5;font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}button,input,select{font:inherit}.app{min-height:100vh;background:#090909}.top{position:sticky;top:0;z-index:5;background:#090909ed;backdrop-filter:blur(14px);border-bottom:1px solid #303030}.topinner,.shell{max-width:1200px;margin:auto;padding:0 18px}.topinner{height:66px;display:flex;align-items:center;justify-content:space-between}.brand{font-size:20px;font-weight:850;letter-spacing:-.8px}.brand span{color:#999}.season,.pill{border:1px solid #383838;border-radius:999px;padding:6px 10px;color:#ddd;font-size:12px}.hero{padding:30px 0 20px}.eyebrow{color:#aaa;text-transform:uppercase;letter-spacing:2px;font-size:10px;font-weight:700}.hero h1{font-size:clamp(28px,5vw,44px);line-height:1.05;letter-spacing:-1.7px;margin:8px 0}.hero p,.muted{color:#a1a1aa}.hero p{max-width:650px;margin:8px 0}.nav{display:flex;gap:7px;overflow:auto;padding:10px 0 16px;scrollbar-width:none}.nav button,select{border:1px solid #303030;background:#111;color:#bbb;border-radius:8px;padding:8px 12px;white-space:nowrap}.nav button.active{background:#f2f2f2;color:#090909;border-color:#f2f2f2}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:13px;padding-bottom:35px}.card{background:#141414;border:1px solid #303030;border-radius:13px;padding:16px;min-width:0}.span8{grid-column:span 8}.span4{grid-column:span 4}.span12{grid-column:span 12}.span6{grid-column:span 6}.cardhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:13px}.card h2{font-size:15px;margin:0 0 10px}.cardhead h2{margin:0}.small{font-size:11px;color:#a1a1aa}.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.stat{background:#1b1b1b;border:1px solid #303030;border-radius:10px;padding:12px;min-width:0}.stat b{display:block;font-size:23px;letter-spacing:-1px}.stat span{font-size:11px;color:#a1a1aa}.compgrid{grid-template-columns:repeat(4,minmax(0,1fr))}.comp{color:#eee;text-align:left;cursor:pointer}.comp b{font-size:12px;margin-top:5px}.tablewrap{overflow:auto;margin-top:12px}table{border-collapse:collapse;width:100%;min-width:650px;text-align:left}th{font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.7px;font-weight:650}td,th{padding:10px 8px;border-bottom:1px solid #292929}td{font-size:12px}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}.team{font-weight:650}.notice,.result{background:#1b1b1b;border:1px solid #3a3a3a;border-radius:9px;padding:12px;color:#c7c7c7;font-size:12px}.error{margin:10px 0;color:#ffd0d0}.primary{background:#f2f2f2;color:#090909;border:0;border-radius:8px;padding:10px 14px;font-weight:750;cursor:pointer}.field{display:grid;gap:6px;margin:12px 0}.field label{font-size:11px;color:#aaa}.field input{width:100%;background:#0d0d0d;color:white;border:1px solid #383838;border-radius:8px;padding:10px}.result{margin-top:12px} .table-search{display:grid;gap:10px;padding:12px;background:#101010;border:1px solid #303030;border-radius:10px;margin:13px 0}.table-search-main{display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:8px}.table-search-main input,.table-search-main select,.table-filters input,.table-filters select{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.table-filters{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.table-filters label{display:grid;gap:4px;color:#aaa;font-size:10px;flex:1;min-width:120px}.table-filters button{min-height:37px}.league-table table{min-width:760px}.league-table th,.league-table td{white-space:nowrap}.position{font-weight:800;color:#eee}.form-cell{color:#bbb;font-variant-numeric:tabular-nums}.table-footnote{margin-top:9px}.match-search{display:grid;gap:9px;padding:12px;background:#101010;border:1px solid #303030;border-radius:10px;margin-top:12px}.search-main{display:grid;grid-template-columns:minmax(0,1fr) 150px;gap:8px}.search-main input,.search-main select,.search-dates input{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.search-dates{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.search-dates label{display:grid;gap:4px;color:#aaa;font-size:10px;flex:1;min-width:120px}.search-dates button{min-height:37px}.matchopen{background:#222;color:#eee;border:1px solid #444;border-radius:7px;padding:6px 9px;cursor:pointer;font-size:11px}.matchdetail{margin-top:18px;padding:14px;border:1px solid #3a3a3a;border-radius:10px;background:#101010}.matchscore{display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:700}.matchscore b{font-size:20px;white-space:nowrap}.matchscore span{max-width:35%;overflow-wrap:anywhere}.model-controls{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:16px 0}.model-controls label{display:grid;gap:6px;color:#aaa;font-size:11px}.model-controls select,.model-controls input{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.lambda-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:14px 0}.lambda{display:grid;gap:5px;background:#1b1b1b;border:1px solid #303030;border-radius:10px;padding:13px}.lambda span,.lambda small{color:#aaa;font-size:11px}.lambda b{font-size:26px}.result-heading{font-size:13px;margin:20px 0 9px}.prob-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.probability{display:flex;justify-content:space-between;align-items:center;gap:8px;background:#1b1b1b;border:1px solid #303030;border-radius:8px;padding:11px}.probability span{font-size:11px;color:#bbb}.probability b{font-size:14px}.footer{border-top:1px solid #303030;padding:20px 0 35px;color:#777;font-size:11px}.muted{line-height:1.6}@media(max-width:700px){.table-search-main{grid-template-columns:1fr}.table-filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.table-filters button{width:100%}.league-table table{min-width:700px}.topinner,.shell{padding:0 13px}.span8,.span4,.span6{grid-column:span 12}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.compgrid{grid-template-columns:repeat(2,minmax(0,1fr))}.hero{padding-top:23px}.card{padding:13px}.topinner{height:58px}.cardhead{align-items:flex-start;flex-wrap:wrap}.model-controls{grid-template-columns:repeat(2,minmax(0,1fr))}.prob-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.lambda-grid{grid-template-columns:1fr}}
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
    `}
    </style>
  </main>;
}

function TeamLabel({name,logo}:{name:string;logo?:string}) { const initials=String(name).trim().split(/\s+/).slice(0,2).map(part=>part[0]||"").join("").toUpperCase(); return <span className="team-identity"><span className="team-crest">{initials}{logo&&<img src={logo} alt="" loading="lazy" onError={e=>{e.currentTarget.style.display="none";}}/>}</span><span className="team-identity-name">{name}</span></span>; }


function Stat({value,label}:{value:unknown;label:string}) { return <div className="stat"><b>{value as any}</b><span>{label}</span></div>; }
function Probability({label,value}:{label:string;value:number}) { return <div className="probability"><span>{label}</span><b>{pct(value)}</b></div>; }
