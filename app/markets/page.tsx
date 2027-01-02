"use client";

import { useEffect, useMemo, useState } from "react";

type Match = {season:string;status:string;home_score:number|null;away_score:number|null;kickoff_at:string;home_team_id:string;away_team_id:string;competition_id:string;provider_id:string};
type Team = {name:string;short_name?:string;provider_id:string;competition_id:string;season:string};
type Competition = {name:string;provider_id:string;season:string};
type Fixture = Match & {homeName:string;awayName:string;competitionName:string};
const BASE="/Football-/data/";
const finished=(m:Match)=>/finished|complete|completed|full time|fulltime|ft/i.test(m.status)&&Number.isInteger(m.home_score)&&Number.isInteger(m.away_score)&&m.home_score!==null&&m.away_score!==null&&m.home_score>=0&&m.away_score>=0&&m.home_team_id!==m.away_team_id;
const avg=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const poisson=(k:number,l:number)=>{let p=Math.exp(-l);for(let i=1;i<=k;i++)p*=l/i;return p;};
const pct=(p:number)=>`${(p*100).toFixed(1)}%`;
const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
function modelFor(matches:Match[],fixture:Match){
 const history=matches.filter(m=>finished(m)&&m.competition_id===fixture.competition_id&&m.season==="2026/2027"&&Date.parse(m.kickoff_at)<Date.parse(fixture.kickoff_at));
 const latest=Date.parse(fixture.kickoff_at);
 const weight=(m:Match)=>Math.exp(-Math.LN2*Math.max(0,(latest-Date.parse(m.kickoff_at))/86400000)/180);
 let hgf=0,hga=0,hw=0,agf=0,aga=0,aw=0,lhf=0,law=0,lhw=0,lawt=0;
 const team=new Map<string,{hf:number;ha:number;hn:number;af:number;aa:number;an:number}>();
 const get=(id:string)=>{let s=team.get(id);if(!s){s={hf:0,ha:0,hn:0,af:0,aa:0,an:0};team.set(id,s);}return s;};
 for(const m of history){const w=weight(m),hg=Number(m.home_score),ag=Number(m.away_score);hgf+=hg*w;hga+=ag*w;hw+=w;agf+=ag*w;aga+=hg*w;aw+=w;const h=get(m.home_team_id),a=get(m.away_team_id);h.hf+=hg*w;h.ha+=ag*w;h.hn+=w;a.af+=ag*w;a.aa+=hg*w;a.an+=w;}
 const leagueHome=hw?hgf/hw:1.35,leagueAway=aw?agf/aw:1.1;
 const hs=get(fixture.home_team_id),as=get(fixture.away_team_id);
 const attackH=(hs.hf+leagueHome*3)/(hs.hn+3)/Math.max(.1,leagueHome);
 const defenceA=(as.aa+leagueHome*3)/(as.an+3)/Math.max(.1,leagueHome);
 const attackA=(as.af+leagueAway*3)/(as.an+3)/Math.max(.1,leagueAway);
 const defenceH=(hs.ha+leagueAway*3)/(hs.hn+3)/Math.max(.1,leagueAway);
 const home=clamp(leagueHome*attackH*defenceA,.12,4.5),away=clamp(leagueAway*attackA*defenceH,.12,4.5);
 const grid:number[][]=[];let total=0;
 for(let h=0;h<=10;h++){grid[h]=[];for(let a=0;a<=10;a++){const p=poisson(h,home)*poisson(a,away);grid[h][a]=p;total+=p;}}
 let hp=0,dp=0,ap=0,bt=0,o15=0,o25=0,o35=0,home05=0,home15=0,home25=0,away05=0,away15=0,away25=0;
 grid.forEach((row,h)=>row.forEach((raw,a)=>{const p=raw/total;if(h>a)hp+=p;else if(h===a)dp+=p;else ap+=p;if(h>0&&a>0)bt+=p;if(h+a>=2)o15+=p;if(h+a>=3)o25+=p;if(h+a>=4)o35+=p;if(h>=1)home05+=p;if(h>=2)home15+=p;if(h>=3)home25+=p;if(a>=1)away05+=p;if(a>=2)away15+=p;if(a>=3)away25+=p;}));
 return {home,away,homeWin:hp,draw:dp,awayWin:ap,bttsYes:bt,bttsNo:1-bt,over15:o15,under15:1-o15,over25:o25,under25:1-o25,over35:o35,under35:1-o35,home05,home15,home25,away05,away15,away25,observations:history.length,homeSample:hs.hn,awaySample:as.an};
}
function teamLabel(id:string,teams:Team[]){const t=teams.find(x=>id.endsWith("_"+x.provider_id));return t?.short_name||t?.name||id;}
function fairOdds(p:number){return p>0? (1/p).toFixed(2):"—";}
const marketRows=(m:ReturnType<typeof modelFor>)=>[
 ["Home win",m.homeWin],["Draw",m.draw],["Away win",m.awayWin],
 ["Over 1.5 goals",m.over15],["Under 1.5 goals",m.under15],["Over 2.5 goals",m.over25],["Under 2.5 goals",m.under25],["Over 3.5 goals",m.over35],["Under 3.5 goals",m.under35],
 ["Both teams score — Yes",m.bttsYes],["Both teams score — No",m.bttsNo],
 ["Home team over 0.5",m.home05],["Home team over 1.5",m.home15],["Home team over 2.5",m.home25],
 ["Away team over 0.5",m.away05],["Away team over 1.5",m.away15],["Away team over 2.5",m.away25]
] as [string,number][];

export default function MarketsPage(){
 const [matches,setMatches]=useState<Match[]>([]),[teams,setTeams]=useState<Team[]>([]),[competitions,setCompetitions]=useState<Competition[]>([]);
 const [loading,setLoading]=useState(true),[error,setError]=useState(""),[competition,setCompetition]=useState("all"),[selected,setSelected]=useState(""),[odds,setOdds]=useState<Record<string,string>>({});
 useEffect(()=>{let live=true;(async()=>{try{const [m,t,c]=await Promise.all(["matches","teams","competitions"].map(x=>fetch(BASE+x+".json",{cache:"no-store"}).then(r=>{if(!r.ok)throw Error("Snapshot unavailable: "+x);return r.json()})));if(live){setMatches(m.rows??[]);setTeams(t.rows??[]);setCompetitions(c.rows??[]);}}catch(e){if(live)setError(e instanceof Error?e.message:"Could not load data");}finally{if(live)setLoading(false);}})();return()=>{live=false;}},[]);
 const fixtures=useMemo(()=>{const now=Date.now();return matches.filter(m=>!finished(m)&&Date.parse(m.kickoff_at)>=now&&m.home_team_id&&m.away_team_id).map(m=>({...m,homeName:teamLabel(m.home_team_id,teams),awayName:teamLabel(m.away_team_id,teams),competitionName:competitions.find(c=>c.provider_id===m.competition_id)?.name??m.competition_id})).filter(f=>competition==="all"||f.competition_id===competition).sort((a,b)=>Date.parse(a.kickoff_at)-Date.parse(b.kickoff_at));},[matches,teams,competitions,competition]);
 useEffect(()=>{if(fixtures.length&&!fixtures.some(f=>f.provider_id===selected))setSelected(fixtures[0].provider_id);},[fixtures,selected]);
 const fixture=fixtures.find(f=>f.provider_id===selected);
 const model=useMemo(()=>fixture?modelFor(matches,fixture):null,[matches,fixture]);
 const rows=model?marketRows(model):[];
 return <main className="min-h-screen bg-[#090909] text-[#f4f4f4]"><style>{`
 *{box-sizing:border-box}.wrap{max-width:1100px;margin:auto;padding:18px 15px 55px}.top{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #292929;padding:10px 0 18px}.brand{font-weight:900;letter-spacing:.16em}.brand span{color:#777}.link{color:#bbb;text-decoration:none;border:1px solid #333;border-radius:30px;padding:9px 13px;font-size:12px}.hero{padding:34px 0 22px}.eyebrow{font-size:10px;letter-spacing:.18em;color:#888;font-weight:800}.hero h1{font-size:clamp(34px,7vw,54px);letter-spacing:-.06em;line-height:1.02;margin:10px 0}.hero p,.muted{color:#999;font-size:13px;line-height:1.65;max-width:720px}.control{display:grid;grid-template-columns:1fr 2fr;gap:10px;margin:16px 0}.field{background:#101010;border:1px solid #303030;border-radius:12px;padding:12px}.field label{display:block;font-size:10px;color:#888;letter-spacing:.1em;margin-bottom:7px}.field select,.field input{width:100%;background:#080808;border:1px solid #333;color:#eee;border-radius:8px;padding:11px}.fixture{display:block;width:100%;text-align:left;background:#101010;color:#eee;border:1px solid #292929;border-radius:12px;padding:14px;margin:7px 0;cursor:pointer}.fixture.active{border-color:#eee;background:#191919}.fixture small{display:block;color:#888;font-size:10px;margin-bottom:6px}.fixture strong{font-size:14px}.fixture em{float:right;color:#888;font-size:11px;font-style:normal}.layout{display:grid;grid-template-columns: minmax(220px,.85fr) minmax(0,1.7fr);gap:14px}.panel{background:#101010;border:1px solid #292929;border-radius:14px;padding:16px}.panel h2{font-size:17px;margin:0 0 12px}.metricgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin:12px 0}.metric{border:1px solid #292929;background:#0b0b0b;border-radius:11px;padding:13px}.metric small{display:block;color:#888;font-size:9px;letter-spacing:.08em}.metric b{display:block;font-size:25px;margin-top:7px}.metric span{display:block;color:#888;font-size:10px;margin-top:3px}.market{display:grid;grid-template-columns:1fr 78px 86px 100px;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid #292929;font-size:12px}.market.head{color:#888;font-size:10px}.market input{width:100%;min-width:0;background:#080808;color:#eee;border:1px solid #333;border-radius:7px;padding:8px}.market b{font-variant-numeric:tabular-nums}.edge{color:#bbb}.note{border:1px solid #393939;background:#151515;border-radius:11px;padding:13px;color:#aaa;font-size:12px;line-height:1.6;margin-top:12px}.empty{padding:22px;border:1px solid #333;border-radius:12px;color:#aaa;font-size:13px}@media(max-width:700px){.layout{grid-template-columns:1fr}.control{grid-template-columns:1fr}.metricgrid{grid-template-columns:repeat(3,1fr)}.market{grid-template-columns:1fr 58px 65px 78px;gap:5px;font-size:11px}.metric{padding:10px}.metric b{font-size:20px}}`}</style>
 <div className="wrap"><header className="top"><div className="brand">FOOTBALL<span>.</span></div><a className="link" href="/Football-/">← Main site</a></header>
 <section className="hero"><div className="eyebrow">FOOTBALL / MARKET RESEARCH</div><h1>Match markets.<br/>Measured properly.</h1><p>Model-derived probabilities for upcoming fixtures, built from completed 2026/27 results available before each kickoff. Compare your own decimal odds with model fair odds. No bookmaker feed or live prices are implied.</p></section>
 {loading?<div className="empty">Loading match data…</div>:error?<div className="empty">Data error: {error}</div>:fixtures.length===0?<div className="empty">No upcoming fixtures found in the published 2026/27 snapshot.</div>:<>
 <div className="control"><div className="field"><label>COMPETITION</label><select value={competition} onChange={e=>setCompetition(e.target.value)}><option value="all">All competitions</option>{competitions.map(c=><option key={c.provider_id} value={c.provider_id}>{c.name}</option>)}</select></div><div className="field"><label>SELECT FIXTURE</label><select value={selected} onChange={e=>setSelected(e.target.value)}>{fixtures.map(f=><option key={f.provider_id} value={f.provider_id}>{f.homeName} vs {f.awayName} · {new Date(f.kickoff_at).toLocaleString()}</option>)}</select></div></div>
 <div className="layout"><section className="panel"><h2>Upcoming fixtures</h2>{fixtures.slice(0,35).map(f=><button key={f.provider_id} className={"fixture "+(f.provider_id===selected?"active":"")} onClick={()=>setSelected(f.provider_id)}><small>{f.competitionName} · {new Date(f.kickoff_at).toLocaleString()}</small><strong>{f.homeName} vs {f.awayName}</strong><em>Analyse →</em></button>)}</section>
 <section className="panel">{fixture&&model?<><div className="eyebrow">{fixture.competitionName}</div><h2 style={{fontSize:24,margin:"8px 0"}}>{fixture.homeName} vs {fixture.awayName}</h2><div className="muted">{new Date(fixture.kickoff_at).toLocaleString()} · Historical observations used: {model.observations}</div><div className="metricgrid"><div className="metric"><small>HOME EXPECTED GOALS</small><b>{model.home.toFixed(2)}</b><span>{model.homeSample.toFixed(1)} weighted home matches</span></div><div className="metric"><small>AWAY EXPECTED GOALS</small><b>{model.away.toFixed(2)}</b><span>{model.awaySample.toFixed(1)} weighted away matches</span></div><div className="metric"><small>BTTS YES</small><b>{pct(model.bttsYes)}</b><span>Independent Poisson model</span></div></div>
 <div className="market head"><span>MARKET</span><span>MODEL</span><span>FAIR ODDS</span><span>YOUR ODDS</span></div>
 {rows.map(([label,p])=>{const key=label+"|"+fixture.provider_id;const input=odds[key]??"";const dec=Number(input);const valid=input.trim()!==""&&Number.isFinite(dec)&&dec>1;const implied=valid?1/dec:NaN;const edge=valid?p-implied:NaN;return <div className="market" key={label}><span>{label}</span><b>{pct(p)}</b><b>{fairOdds(p)}</b><input inputMode="decimal" placeholder="e.g. 1.90" value={input} onChange={e=>setOdds(old=>({...old,[key]:e.target.value}))}/>{valid&&<span className="edge" style={{gridColumn:"2 / -1"}}>Implied {pct(implied)} · Model edge {edge>=0?"+":""}{(edge*100).toFixed(1)} percentage points</span>}</div>})}
 <div className="note"><strong>Model and data limitations:</strong> weighted historical team scoring rates with a 180-day half-life and a three-match league-average prior; independent Poisson score model, not a bookmaker forecast. Fair odds are 1 / model probability and exclude bookmaker margin. Entered odds are user-supplied, not live verified prices. Small samples and missing data can materially change estimates. No market is a guaranteed outcome.</div></>:<div className="empty">Choose a fixture to view its market analysis.</div>}</section></div>
 </>}
 <p className="muted" style={{marginTop:18}}>Analysis only. No accounts, deposits, withdrawals, bet placement or bookmaker integration. Probabilities are estimates, not guarantees.</p>
 </div></main>;
}
