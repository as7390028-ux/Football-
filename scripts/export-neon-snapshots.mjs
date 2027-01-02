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

  console.log("shots: " + shots.length + " exported across shots-1.json (" +
    firstHalf.length + ") and shots-2.json (" + secondHalf.length + ")");
} finally {
  await pool.end();
}
