"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Row = Record<string, any> & { $id: string };
type Tab = "overview" | "leagues" | "teams" | "fixtures" | "models";
const ENDPOINT = "https://sgp.cloud.appwrite.io/v1";
const PROJECT = "6b320dfa00059300888a";
const DB = "6b320eaf0007e1c5e91a";
const SEASON = "2026/2027";
const LEAGUES = ["Premier League","La Liga","Bundesliga","Serie A","Ligue 1","UEFA Champions League","UEFA Europa League","UEFA Conference League","Turkish Süper Lig","Eredivisie","Saudi Pro League"];
const query = (method: string, attribute: string, values: unknown[]) => JSON.stringify({ method, attribute, values });
const n = (v: unknown) => Number.isFinite(Number(v)) ? Number(v) : 0;
const fmt = (v: unknown) => v === null || v === undefined || v === "" ? "—" : String(v);
const escDate = (v: unknown) => v ? new Date(String(v)).toLocaleString() : "—";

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

function poisson(k: number, lambda: number) { let p = Math.exp(-lambda); for (let i=1;i<=k;i++) p *= lambda/i; return p; }
function scoreMatrix(home: number, away: number, rho = 0, dc = false) {
  const grid: number[][] = [];
  for (let h=0;h<=8;h++) { grid[h]=[]; for(let a=0;a<=8;a++) {
    let p=poisson(h,home)*poisson(a,away);
    if(dc) { let tau=1; if(h===0&&a===0) tau=1-home*away*rho; else if(h===0&&a===1) tau=1+home*rho; else if(h===1&&a===0) tau=1+away*rho; else if(h===1&&a===1) tau=1-rho; p*=Math.max(0,tau); }
    grid[h][a]=p;
  }} return grid;
}
function probabilities(grid: number[][]) {
  let home=0,draw=0,away=0,btts=0,over=0,total=0;
  grid.forEach((row,h)=>row.forEach((p,a)=>{total+=p;if(h>a)home+=p;else if(h===a)draw+=p;else away+=p;if(h&&a)btts+=p;if(h+a>=3)over+=p;}));
  return {home:home/total,draw:draw/total,away:away/total,btts:btts/total,over:over/total};
}
const pct = (v: number) => `${(v*100).toFixed(1)}%`;

export default function Home() {
  const [tab,setTab]=useState<Tab>("overview");
  const [competitions,setCompetitions]=useState<Row[]>([]);
  const [selected,setSelected]=useState("");
  const [matchesTotal,setMatchesTotal]=useState(0);
  const [standings,setStandings]=useState<Row[]>([]);
  const [teamStats,setTeamStats]=useState<Row[]>([]);
  const [teams,setTeams]=useState<Row[]>([]);
  const [matches,setMatches]=useState<Row[]>([]);
  const [selectedMatch,setSelectedMatch]=useState<Row|null>(null);
  const matchDetailRef=useRef<HTMLDivElement|null>(null);
  const [matchStats,setMatchStats]=useState<Row[]>([]);
  const [matchStatsBusy,setMatchStatsBusy]=useState(false);
  const [matchStatsError,setMatchStatsError]=useState("");
  const [status,setStatus]=useState("Connecting to Appwrite…");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [homeLambda,setHomeLambda]=useState("1.45");
  const [awayLambda,setAwayLambda]=useState("1.10");
  const [rho,setRho]=useState("-0.08");
  const [calculated,setCalculated]=useState(false);
  const [matchSearch,setMatchSearch]=useState("");
  const [matchStatusFilter,setMatchStatusFilter]=useState("all");
  const [matchDateFrom,setMatchDateFrom]=useState("");
  const [matchDateTo,setMatchDateTo]=useState("");

  const teamNames=useMemo(()=>Object.fromEntries(teams.map(t=>[t.$id,t.name||t.short_name||t.$id])),[teams]);
  const selectedName=competitions.find(c=>c.$id===selected)?.name||"Competition";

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
    setBusy(true); setError("");
    try {
      const [s,t,ts,m] = await Promise.all([
        fetchRows("standings",[query("equal","competition_id",[competitionId])]),
        fetchRows("teams",[query("equal","competition_id",[competitionId]),query("equal","season",[SEASON])],true),
        fetchRows("team_season_stats",[query("equal","competition_id",[competitionId]),query("equal","season",[SEASON])],true),
        fetchRows("matches",[query("equal","season",[SEASON]),query("equal","competition_id",[competitionId])],true)
      ]);
      setStandings(s.rows.sort((a,b)=>n(b.points)-n(a.points)||n(b.goal_difference)-n(a.goal_difference)||n(b.goals_for)-n(a.goals_for)));
      setTeams(t.rows); setTeamStats(ts.rows);
      setMatches(m.rows.sort((a,b)=>new Date(String(b.kickoff_at||0)).getTime()-new Date(String(a.kickoff_at||0)).getTime()));
    } catch(e) { setError(e instanceof Error?e.message:"Could not load competition data."); }
    finally { setBusy(false); }
  },[]);

  useEffect(()=>{
    (async()=>{
      try {
        const [c,m]=await Promise.all([
          fetchRows("competitions",[query("equal","season",[SEASON])],true),
          fetchRows("matches",[query("equal","season",[SEASON])])
        ]);
        const sorted=c.rows.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
        setCompetitions(sorted); setMatchesTotal(m.total);
        if(sorted.length){setSelected(sorted[0].$id);setStatus(`Connected · ${sorted.length} competitions · ${m.total.toLocaleString()} match records`);}
        else setStatus("No 2026/27 competitions found.");
      } catch(e) { setStatus("Data connection failed."); setError(e instanceof Error?e.message:"Appwrite connection failed."); }
    })();
  },[]);

  useEffect(()=>{ if(selected) loadCompetition(selected); },[selected,loadCompetition]);
  useEffect(()=>{ if(selectedMatch) matchDetailRef.current?.scrollIntoView({behavior:"smooth",block:"start"}); },[selectedMatch]);

  const openMatch = async (match: Row) => {
    setSelectedMatch(match); setMatchStats([]); setMatchStatsError(""); setMatchStatsBusy(true);
    try {
      const result = await fetchRows("team_match_stats", [query("equal","match_id",[match.provider_id])]);
      setMatchStats(result.rows);
      if (!result.rows.length) setMatchStatsError("No match statistics have been imported for this match yet.");
    } catch (e) {
      setMatchStatsError(e instanceof Error ? e.message : "Could not load match statistics.");
    } finally { setMatchStatsBusy(false); }
  };

  const model = calculated && Number(homeLambda)>0 && Number(awayLambda)>0 ? probabilities(scoreMatrix(Number(homeLambda),Number(awayLambda))) : null;
  const dcModel = calculated && Number(homeLambda)>0 && Number(awayLambda)>0 ? probabilities(scoreMatrix(Number(homeLambda),Number(awayLambda),Number(rho),true)) : null;

  const tabs: {id:Tab;label:string}[]=[{id:"overview",label:"Overview"},{id:"leagues",label:"Leagues"},{id:"teams",label:"Teams"},{id:"fixtures",label:"Fixtures & results"},{id:"models",label:"Model lab"}];
  return <main className="app">
    <header className="top"><div className="topinner"><div className="brand">FOOTBALL<span>.</span></div><div className="season">SEASON 2026/27</div></div></header>
    <div className="shell">
      <section className="hero"><div className="eyebrow">Football data & statistical models</div><h1>See the game<br/>through numbers.</h1><p>League standings, team performance, fixtures and transparent statistical modelling for the 2026/27 season.</p></section>
      <nav className="nav">{tabs.map(t=><button key={t.id} className={tab===t.id?"active":""} onClick={()=>setTab(t.id)}>{t.label}</button>)}</nav>
      {error&&<div className="notice error">{error}</div>}
      {tab==="overview"&&<section className="grid">
        <div className="card span8"><div className="cardhead"><h2>Competition overview</h2><span className="pill">2026/27</span></div><div className="stats"><Stat value={competitions.length||"—"} label="Competitions"/><Stat value={matchesTotal?matchesTotal.toLocaleString():"—"} label="Matches recorded"/><Stat value={teamStats.length||"—"} label="Team stat rows loaded"/><Stat value={busy?"Updating":"Live"} label="Connection"/></div><p className="small">Match totals are read directly from Appwrite. Detailed data loads for the selected competition.</p></div>
        <div className="card span4"><div className="cardhead"><h2>Data connection</h2><span className="pill">Live status</span></div><p className="muted">{status}</p><div className="notice">Read-only connection to public Appwrite tables. No data is modified.</div></div>
        <div className="card span12"><div className="cardhead"><h2>Competitions</h2><span className="small">{competitions.length} connected</span></div><div className="stats compgrid">{competitions.map(c=><button className="stat comp" key={c.$id} onClick={()=>{setSelected(c.$id);setTab("leagues");}}><span>{c.name}</span><b>Open →</b></button>)}</div></div>
        <div className="card span6"><h2>What this site tracks</h2><p className="muted">Home and away goals, goals conceded, expected goals (xG), standings, form, scoring patterns and team performance.</p></div>
        <div className="card span6"><h2>Model methodology</h2><p className="muted">Poisson goal distributions and Dixon–Coles low-score adjustment, with transparent inputs, uncertainty and validation.</p></div>
      </section>}
      {tab==="leagues"&&<section className="card"><div className="cardhead"><h2>League tables</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div><p className="small">{selectedName} · {busy?"Loading…":`${standings.length} standings rows`}</p><div className="tablewrap"><table><thead><tr>{["#","Club","P","W","D","L","GF","GA","GD","Pts"].map((x,i)=><th className={i>1?"num":""} key={x}>{x}</th>)}</tr></thead><tbody>{standings.length?standings.map((x,i)=><tr key={x.$id}><td>{i+1}</td><td className="team">{teamNames[x.team_id]||x.team_id}</td>{["played","won","drawn","lost","goals_for","goals_against","goal_difference","points"].map(k=><td className="num" key={k}>{fmt(x[k])}</td>)}</tr>):<tr><td colSpan={10} className="muted">No standings available for this competition.</td></tr>}</tbody></table></div></section>}
      {tab==="teams"&&<section className="card"><div className="cardhead"><h2>Team statistics</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div><p className="muted">2026/27 home and away performance. Missing xG values remain unavailable.</p><div className="tablewrap"><table><thead><tr>{["Team","Home P","Home GF","Home GA","Away P","Away GF","Away GA","Home xG","Home xGA","Away xG","Away xGA"].map((x,i)=><th className={i?"num":""} key={x}>{x}</th>)}</tr></thead><tbody>{teamStats.map(x=><tr key={x.$id}><td className="team">{teamNames[x.team_id]||x.team_id}</td>{["home_played","home_goals_for","home_goals_against","away_played","away_goals_for","away_goals_against","home_xg","home_xga","away_xg","away_xga"].map(k=><td className="num" key={k}>{fmt(x[k])}</td>)}</tr>)}{!teamStats.length&&<tr><td colSpan={11} className="muted">No team statistics found.</td></tr>}</tbody></table></div></section>}
      {tab==="fixtures"&&<section className="card"><div className="cardhead"><h2>Fixtures & results</h2><select value={selected} onChange={e=>setSelected(e.target.value)}>{competitions.map(c=><option key={c.$id} value={c.$id}>{c.name}</option>)}</select></div><p className="small">{filteredMatches.length} of {matches.length} matches · {selectedName} · newest first. Select a match to open its details.</p>
        <div className="match-search">
          <div className="search-main"><input aria-label="Search matches" type="search" placeholder="Search team, score or match…" value={matchSearch} onChange={e=>setMatchSearch(e.target.value)}/><select aria-label="Filter match status" value={matchStatusFilter} onChange={e=>setMatchStatusFilter(e.target.value)}><option value="all">All matches</option><option value="finished">Finished</option><option value="upcoming">Upcoming</option><option value="live">Live</option></select></div>
          <div className="search-dates"><label>From <input type="date" value={matchDateFrom} onChange={e=>setMatchDateFrom(e.target.value)}/></label><label>To <input type="date" value={matchDateTo} onChange={e=>setMatchDateTo(e.target.value)}/></label><button className="matchopen" onClick={()=>{setMatchSearch("");setMatchStatusFilter("all");setMatchDateFrom("");setMatchDateTo("");}}>Clear filters</button></div>
        </div>
        <div className="tablewrap"><table><thead><tr><th>Date</th><th>Home</th><th className="num">Score</th><th>Away</th><th>Status</th></tr></thead><tbody>{filteredMatches.map(m=><tr key={m.$id}><td>{escDate(m.kickoff_at)}</td><td>{teamNames[m.home_team_id]||m.home_team_id}</td><td className="num">{fmt(m.home_score)} – {fmt(m.away_score)}</td><td>{teamNames[m.away_team_id]||m.away_team_id}</td><td><button className="matchopen" onClick={()=>openMatch(m)}>Details ↗</button></td></tr>)}{!filteredMatches.length&&<tr><td colSpan={5} className="muted">No matches match these filters.</td></tr>}        
        </tbody></table></div>
        {selectedMatch&&<div className="matchdetail" ref={matchDetailRef}>
          <div className="cardhead"><h2>Match details</h2><button className="matchopen" onClick={()=>setSelectedMatch(null)}>Close ×</button></div>
          <div className="matchscore"><span>{teamNames[selectedMatch.home_team_id]||selectedMatch.home_team_id}</span><b>{fmt(selectedMatch.home_score)} – {fmt(selectedMatch.away_score)}</b><span>{teamNames[selectedMatch.away_team_id]||selectedMatch.away_team_id}</span></div>
          <p className="small">{escDate(selectedMatch.kickoff_at)} · {fmt(selectedMatch.status)}</p>
          {matchStatsBusy?<p className="muted">Loading match statistics…</p>:matchStatsError?<div className="notice">{matchStatsError}</div>:<div className="tablewrap"><table><thead><tr><th>Team</th><th className="num">xG · PitchAPI</th><th className="num">xGA · PitchAPI</th><th className="num">Shots</th><th className="num">On target</th><th className="num">Possession</th></tr></thead><tbody>{matchStats.map(s=><tr key={s.$id}><td className="team">{teamNames[s.team_id]||s.team_id}</td><td className="num">{fmt(s.xg)}</td><td className="num">{fmt(s.xga)}</td><td className="num">{fmt(s.shots)}</td><td className="num">{fmt(s.shots_on_target)}</td><td className="num">{s.possession===null||s.possession===undefined?"—":fmt(s.possession)+"%"}</td></tr>)}</tbody></table></div>}
        </div>}

        </section>}
      {tab==="models"&&<section className="grid">
        <div className="card span6"><h2>Poisson goal calculator</h2><p className="small">Educational probability calculator. Enter expected goals (λ).</p><Field label="Home expected goals (λ)" value={homeLambda} onChange={setHomeLambda}/><Field label="Away expected goals (λ)" value={awayLambda} onChange={setAwayLambda}/><button className="primary" onClick={()=>setCalculated(true)}>Calculate probabilities</button>{model&&<div className="result"><div className="stats"><Stat value={pct(model.home)} label="Home outcome"/><Stat value={pct(model.draw)} label="Draw"/><Stat value={pct(model.away)} label="Away outcome"/><Stat value={pct(model.btts)} label="Both score"/></div><p className="small">Probability of 3+ total goals: {pct(model.over)} · Scores truncated at 8 goals per team.</p></div>}</div>
        <div className="card span6"><h2>Dixon–Coles adjustment</h2><p className="small">A low-score correction to independent Poisson score probabilities.</p><Field label="Low-score correlation parameter (ρ)" value={rho} onChange={setRho}/><button className="primary" onClick={()=>setCalculated(true)}>Calculate adjusted distribution</button>{dcModel&&<div className="result"><div className="stats"><Stat value={pct(dcModel.home)} label="Home outcome"/><Stat value={pct(dcModel.draw)} label="Draw"/><Stat value={pct(dcModel.away)} label="Away outcome"/><Stat value={pct(dcModel.btts)} label="Both score"/></div><p className="small">Adjusted probabilities use a 0–8 goal grid and are renormalized.</p></div>}</div>
        <div className="card span12"><h2>Model notes</h2><p className="muted">These calculators demonstrate probability distributions; they are not forecasts until calibrated with reliable match data. Dixon–Coles ρ should be estimated from a suitable training sample and validated out of sample. Outputs are uncertain and are not guarantees.</p></div>
      </section>}
      <footer className="footer">FOOTBALL · 2026/27 · Statistical information and educational modelling.</footer>
    </div>
    <style jsx global>{`
      *{box-sizing:border-box}body{margin:0;background:#090909;color:#f5f5f5;font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}button,input,select{font:inherit}.app{min-height:100vh;background:#090909}.top{position:sticky;top:0;z-index:5;background:#090909ed;backdrop-filter:blur(14px);border-bottom:1px solid #303030}.topinner,.shell{max-width:1200px;margin:auto;padding:0 18px}.topinner{height:66px;display:flex;align-items:center;justify-content:space-between}.brand{font-size:20px;font-weight:850;letter-spacing:-.8px}.brand span{color:#999}.season,.pill{border:1px solid #383838;border-radius:999px;padding:6px 10px;color:#ddd;font-size:12px}.hero{padding:30px 0 20px}.eyebrow{color:#aaa;text-transform:uppercase;letter-spacing:2px;font-size:10px;font-weight:700}.hero h1{font-size:clamp(28px,5vw,44px);line-height:1.05;letter-spacing:-1.7px;margin:8px 0}.hero p,.muted{color:#a1a1aa}.hero p{max-width:650px;margin:8px 0}.nav{display:flex;gap:7px;overflow:auto;padding:10px 0 16px;scrollbar-width:none}.nav button,select{border:1px solid #303030;background:#111;color:#bbb;border-radius:8px;padding:8px 12px;white-space:nowrap}.nav button.active{background:#f2f2f2;color:#090909;border-color:#f2f2f2}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:13px;padding-bottom:35px}.card{background:#141414;border:1px solid #303030;border-radius:13px;padding:16px;min-width:0}.span8{grid-column:span 8}.span4{grid-column:span 4}.span12{grid-column:span 12}.span6{grid-column:span 6}.cardhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:13px}.card h2{font-size:15px;margin:0 0 10px}.cardhead h2{margin:0}.small{font-size:11px;color:#a1a1aa}.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.stat{background:#1b1b1b;border:1px solid #303030;border-radius:10px;padding:12px;min-width:0}.stat b{display:block;font-size:23px;letter-spacing:-1px}.stat span{font-size:11px;color:#a1a1aa}.compgrid{grid-template-columns:repeat(4,minmax(0,1fr))}.comp{color:#eee;text-align:left;cursor:pointer}.comp b{font-size:12px;margin-top:5px}.tablewrap{overflow:auto;margin-top:12px}table{border-collapse:collapse;width:100%;min-width:650px;text-align:left}th{font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.7px;font-weight:650}td,th{padding:10px 8px;border-bottom:1px solid #292929}td{font-size:12px}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}.team{font-weight:650}.notice,.result{background:#1b1b1b;border:1px solid #3a3a3a;border-radius:9px;padding:12px;color:#c7c7c7;font-size:12px}.error{margin:10px 0;color:#ffd0d0}.primary{background:#f2f2f2;color:#090909;border:0;border-radius:8px;padding:10px 14px;font-weight:750;cursor:pointer}.field{display:grid;gap:6px;margin:12px 0}.field label{font-size:11px;color:#aaa}.field input{width:100%;background:#0d0d0d;color:white;border:1px solid #383838;border-radius:8px;padding:10px}.result{margin-top:12px}.match-search{display:grid;gap:9px;padding:12px;background:#101010;border:1px solid #303030;border-radius:10px;margin-top:12px}.search-main{display:grid;grid-template-columns:minmax(0,1fr) 150px;gap:8px}.search-main input,.search-main select,.search-dates input{width:100%;min-width:0;background:#0d0d0d;color:#eee;border:1px solid #383838;border-radius:8px;padding:10px}.search-dates{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.search-dates label{display:grid;gap:4px;color:#aaa;font-size:10px;flex:1;min-width:120px}.search-dates button{min-height:37px}.matchopen{background:#222;color:#eee;border:1px solid #444;border-radius:7px;padding:6px 9px;cursor:pointer;font-size:11px}.matchdetail{margin-top:18px;padding:14px;border:1px solid #3a3a3a;border-radius:10px;background:#101010}.matchscore{display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:700}.matchscore b{font-size:20px;white-space:nowrap}.matchscore span{max-width:35%;overflow-wrap:anywhere}.footer{border-top:1px solid #303030;padding:20px 0 35px;color:#777;font-size:11px}.muted{line-height:1.6}@media(max-width:700px){.topinner,.shell{padding:0 13px}.span8,.span4,.span6{grid-column:span 12}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.compgrid{grid-template-columns:repeat(2,minmax(0,1fr))}.hero{padding-top:23px}.card{padding:13px}.topinner{height:58px}.cardhead{align-items:flex-start;flex-wrap:wrap}}
    `}</style>
  </main>;
}

function Stat({value,label}:{value:unknown;label:string}) { return <div className="stat"><b>{value as any}</b><span>{label}</span></div>; }
function Field({label,value,onChange}:{label:string;value:string;onChange:(v:string)=>void}) { return <div className="field"><label>{label}</label><input type="number" min="0.01" max="6" step="0.05" value={value} onChange={e=>onChange(e.target.value)}/></div>; }
