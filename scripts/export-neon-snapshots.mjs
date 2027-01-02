import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 1,
});

const tables = [
  "competitions",
  "teams",
  "matches",
  "team_match_stats",
  "standings",
  "team_season_stats",
];

try {
  const dir = path.join(process.cwd(), "public", "data");
  await fs.mkdir(dir, { recursive: true });

  for (const table of tables) {
    const result = await pool.query("SELECT row_data FROM " + table + " ORDER BY id");
    const rows = result.rows.map((r) => r.row_data);
    await fs.writeFile(
      path.join(dir, table + ".json"),
      JSON.stringify({ rows, total: rows.length })
    );
    console.log(table + ": " + rows.length + " exported");
  }

  // Keep the large shot dataset in two balanced JSON snapshots.
  const shotResult = await pool.query("SELECT row_data FROM shots ORDER BY id");
  const shots = shotResult.rows.map((r) => r.row_data);
  const midpoint = Math.ceil(shots.length / 2);
  const firstHalf = shots.slice(0, midpoint);
  const secondHalf = shots.slice(midpoint);

  await fs.writeFile(
    path.join(dir, "shots-1.json"),
    JSON.stringify({ rows: firstHalf, total: firstHalf.length, part: 1, parts: 2 })
  );
  await fs.writeFile(
    path.join(dir, "shots-2.json"),
    JSON.stringify({ rows: secondHalf, total: secondHalf.length, part: 2, parts: 2 })
  );

  // Remove the old single-file snapshot so consumers cannot accidentally load it.
  await fs.rm(path.join(dir, "shots.json"), { force: true });

  // Publish compact per-match/team xG aggregates for the model UI.
  // Keep raw shots split separately; the browser does not need to download 52 MB to read team xG.
  const xgByMatchTeam = new Map();
  for (const shot of shots) {
    const matchId = String(shot.match_id ?? "");
    const teamId = shot.team_id == null ? "" : String(shot.team_id);
    if (!matchId || !teamId) continue;
    const key = matchId + "|" + teamId;
    let item = xgByMatchTeam.get(key);
    if (!item) {
      item = { match_id: matchId, competition_id: String(shot.competition_id ?? ""), season: shot.season ?? null, team_id: teamId, xg: 0, xgot: 0, shots: 0, xg_shots: 0, xgot_shots: 0 };
      xgByMatchTeam.set(key, item);
    }
    item.shots++;
    const xg = Number(shot.expected_goals);
    if (shot.expected_goals !== null && shot.expected_goals !== undefined && shot.expected_goals !== "" && Number.isFinite(xg) && xg >= 0) {
      item.xg += xg;
      item.xg_shots++;
    }
    const xgot = Number(shot.expected_goals_on_target);
    if (shot.expected_goals_on_target !== null && shot.expected_goals_on_target !== undefined && shot.expected_goals_on_target !== "" && Number.isFinite(xgot) && xgot >= 0) {
      item.xgot += xgot;
      item.xgot_shots++;
    }
  }
  const xgRows = [...xgByMatchTeam.values()].map(item => ({
    ...item,
    xg: Number(item.xg.toFixed(6)),
    xgot: Number(item.xgot.toFixed(6))
  }));
  await fs.writeFile(
    path.join(dir, "shot-match-xg.json"),
    JSON.stringify({ rows: xgRows, total: xgRows.length, source_shots: shots.length })
  );
  console.log("shot-match-xg: " + xgRows.length + " match/team aggregates exported");

  console.log("shots: " + shots.length + " exported across shots-1.json (" +
    firstHalf.length + ") and shots-2.json (" + secondHalf.length + ")");
} finally {
  await pool.end();
}
