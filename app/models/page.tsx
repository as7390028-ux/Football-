"use client";

import { useState } from "react";

const models = [
  { id: "poisson", label: "Poisson", number: "01", title: "Poisson goal model", subtitle: "A count-based model for describing goals.", summary: "The Poisson distribution describes how often a team scores a given number of goals when its expected scoring rate is known.", formula: "P(G=k) = e^(−λ) λᵏ / k!", inputs: ["Observed home and away goals", "Team scoring and conceding records", "Competition home and away averages"], process: ["Estimate each team's scoring and conceding rates.", "Combine team rates with competition averages.", "Compare the model's score-count distribution with observed results."], checks: ["Mean absolute error for goal counts", "Log loss for score-count distributions", "Calibration across held-out seasons"], limitation: "A basic Poisson model assumes a fixed scoring rate and independent team goal counts. Real matches can violate both assumptions." },
  { id: "dc", label: "Dixon–Coles", number: "02", title: "Dixon–Coles model", subtitle: "A Poisson extension for low-score dependence.", summary: "Dixon–Coles extends the independent Poisson framework by adjusting the joint likelihood of four low-scoring outcomes.", formula: "P(x,y) = τρ(x,y) · Pois(x; λ) · Pois(y; μ)", inputs: ["The same match score records used by Poisson", "Home and away team identities", "Match dates for optional time weighting"], process: ["Estimate attack and defence strengths.", "Estimate the low-score adjustment jointly with the scoring parameters.", "Check parameter constraints and stability across seasons."], checks: ["Held-out log loss", "Parameter uncertainty and confidence intervals", "Stability across competitions and seasons"], limitation: "The correction only changes selected low-score cells. It does not fix every limitation of a Poisson model." },
  { id: "xg", label: "xG", number: "03", title: "Expected-goals model", subtitle: "Chance quality, not just final scores.", summary: "An xG model estimates the probability that an individual shot becomes a goal using characteristics of the chance. Team xG is the sum of its shot-level estimates.", formula: "Team xG = Σ probability(goal | shot features)", inputs: ["Shot location and distance", "Shot angle and body part", "Assist type and other available shot context", "Reliable shot outcome labels"], process: ["Build a shot-level dataset.", "Train and validate a goal-probability model.", "Aggregate shot probabilities into team and match xG."], checks: ["Brier score and log loss", "Calibration by xG band", "Performance on a separate time period"], limitation: "If shot-level data is unavailable, do not label goals or team averages as xG. Missing xG must remain visibly missing." },
  { id: "elo", label: "Elo", number: "04", title: "Elo rating model", subtitle: "A changing rating of team strength.", summary: "Elo updates a team's rating after each match. Results against stronger opponents affect the rating differently from results against weaker opponents.", formula: "R′ = R + K · (actual − expected)", inputs: ["Chronological match results", "Home and away teams", "A documented starting-rating policy", "A documented update factor K"], process: ["Set initial team ratings.", "Calculate expected result from rating difference.", "Update both teams after each completed match.", "Evaluate ratings on later matches without using future results."], checks: ["Held-out result log loss", "Brier score", "Rating stability and sensitivity to update settings"], limitation: "Elo is a team-strength rating, not a goal-count model. Basic Elo does not directly estimate scorelines." },
] as const;

export default function ModelsPage() {
  const [active, setActive] = useState<(typeof models)[number]["id"]>("poisson");
  const model = models.find((item) => item.id === active) ?? models[0];
  return (
    <main className="min-h-screen bg-[#090909] text-[#f5f5f5]">
      <style>{`
        *{box-sizing:border-box} .model-shell{max-width:1080px;margin:auto;padding:24px 18px 64px}
        .model-top{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #292929;padding:12px 0 22px;gap:12px}
        .model-brand{font-size:17px;font-weight:850;letter-spacing:.14em}.model-brand span{color:#888}
        .back{color:#c8c8c8;text-decoration:none;border:1px solid #333;border-radius:999px;padding:9px 14px;font-size:12px}
        .eyebrow{font-size:10px;letter-spacing:.2em;color:#999;font-weight:700}.model-hero{padding:42px 0 28px}
        .model-hero h1{font-size:clamp(34px,7vw,58px);line-height:1.02;letter-spacing:-.055em;margin:12px 0}
        .model-hero p{max-width:600px;color:#aaa;line-height:1.65;font-size:14px}
        .tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;border-bottom:1px solid #292929;padding-bottom:14px}
        .tab{background:#111;border:1px solid #292929;color:#aaa;border-radius:12px;padding:14px 10px;text-align:left;cursor:pointer;min-width:0}
        .tab strong{display:block;color:#eee;font-size:13px;margin-top:8px}.tab small{font-size:9px;color:#777;letter-spacing:.12em}
        .tab[aria-selected=true]{background:#f2f2f2;border-color:#f2f2f2;color:#111}.tab[aria-selected=true] strong,.tab[aria-selected=true] small{color:#111}
        .panel{padding-top:24px}.panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
        .panel h2{font-size:clamp(24px,4vw,34px);letter-spacing:-.04em;margin:8px 0}.panel .sub{color:#999;font-size:13px}
        .formula{margin:22px 0;padding:20px;border:1px solid #333;border-radius:14px;background:#101010;font:15px ui-monospace,monospace;overflow-wrap:anywhere}
        .cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:14px}
        .card{border:1px solid #292929;border-radius:14px;padding:18px;background:#0e0e0e}.card h3{font-size:13px;margin:0 0 12px}
        .card p{color:#aaa;font-size:13px;line-height:1.65;margin:0}.card ul,.card ol{padding-left:18px;margin:0;color:#aaa;font-size:13px;line-height:1.8}
        .note{border-left:2px solid #777;padding:12px 14px;color:#aaa;font-size:12px;line-height:1.6;margin-top:14px;background:#101010}
        .model-footer{margin-top:24px;color:#777;font-size:11px;line-height:1.6}
        @media(max-width:560px){.model-shell{padding:14px 13px 40px}.tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.tab{padding:12px}.cards{grid-template-columns:1fr}.model-hero{padding:32px 0 22px}}
      `}</style>
      <div className="model-shell">
        <header className="model-top"><div className="model-brand">FOOTBALL<span>.</span></div><a className="back" href="/Football-/">← Main website</a></header>
        <section className="model-hero"><div className="eyebrow">MODEL LAB / RESEARCH</div><h1>Four ways to<br/>study football.</h1><p>Explore four statistical approaches, understand what data each requires, and compare their assumptions and evaluation methods.</p></section>
        <nav className="tabs" aria-label="Statistical model tabs">
          {models.map((item) => <button key={item.id} className="tab" aria-selected={active === item.id} onClick={() => setActive(item.id)}><small>MODEL {item.number}</small><strong>{item.label}</strong></button>)}
        </nav>
        <section className="panel" aria-live="polite">
          <div className="panel-head"><div><div className="eyebrow">MODEL {model.number}</div><h2>{model.title}</h2><div className="sub">{model.subtitle}</div></div></div>
          <p style={{color:"#bdbdbd",fontSize:14,lineHeight:1.7,maxWidth:760,marginTop:20}}>{model.summary}</p>
          <div className="formula">{model.formula}</div>
          <div className="cards">
            <article className="card"><h3>DATA REQUIREMENTS</h3><ul>{model.inputs.map((v)=><li key={v}>{v}</li>)}</ul></article>
            <article className="card"><h3>HOW IT WORKS</h3><ol>{model.process.map((v)=><li key={v}>{v}</li>)}</ol></article>
            <article className="card"><h3>HOW TO EVALUATE</h3><ul>{model.checks.map((v)=><li key={v}>{v}</li>)}</ul></article>
            <article className="card"><h3>IMPORTANT LIMITATION</h3><p>{model.limitation}</p></article>
          </div>
          <div className="note">Research standard: use chronological train/test splits, keep missing values explicit, document data sources, and never use future matches when evaluating historical model performance.</div>
          <div className="model-footer">Educational statistical reference · Model descriptions are methodological summaries, not guaranteed outcomes.</div>
        </section>
      </div>
    </main>
  );
}
