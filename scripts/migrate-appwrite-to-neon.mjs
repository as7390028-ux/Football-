import { Pool } from "pg";

const APPWRITE_ENDPOINT = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const APPWRITE_PROJECT_ID = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const APPWRITE_DATABASE_ID = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const APPWRITE_API_KEY = process.env.APPWRITE_API_KEY;
const DATABASE_URL = process.env.DATABASE_URL;

if (!APPWRITE_API_KEY) throw new Error("Missing APPWRITE_API_KEY GitHub Actions secret.");
if (!DATABASE_URL) throw new Error("Missing DATABASE_URL GitHub Actions secret.");

const tables = [
  "competitions",
  "teams",
  "matches",
  "team_match_stats",
  "standings",
  "team_season_stats",
  "model_runs",
  "sync_runs",
];

const headers = {
  "Content-Type": "application/json",
  "X-Appwrite-Project": APPWRITE_PROJECT_ID,
  "X-Appwrite-Key": APPWRITE_API_KEY,
  "X-Appwrite-Response-Format": "2.8.0",
};
const db = encodeURIComponent(APPWRITE_DATABASE_ID);
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 3,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 10000,
});

async function appwriteRows(table) {
  const rows = [];
  let offset = 0;
  let expectedTotal = null;

  while (true) {
    const url = new URL(`${APPWRITE_ENDPOINT}/tablesdb/${db}/tables/${table}/rows`);
    url.searchParams.append("queries[]", JSON.stringify({ method: "limit", values: [100] }));
    url.searchParams.append("queries[]", JSON.stringify({ method: "offset", values: [offset] }));
    const response = await fetch(url, { headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Appwrite ${table} HTTP ${response.status}: ${body.message || body.error?.message || "request failed"}`);
    }

    const batch = Array.isArray(body.rows) ? body.rows : [];
    expectedTotal = Number(body.total ?? rows.length + batch.length);
    rows.push(...batch);
    console.log(`Appwrite ${table}: fetched ${rows.length}/${expectedTotal}`);
    if (batch.length < 100 || rows.length >= expectedTotal) break;
    offset += batch.length;
  }

  return { rows, expectedTotal: expectedTotal ?? rows.length };
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS football");
    console.log("Neon schema football is ready.");

    const summary = [];
    for (const table of tables) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS football."${table}" (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      const source = await appwriteRows(table);
      let written = 0;
      for (const row of source.rows) {
        if (!row.$id) throw new Error(`Appwrite ${table} returned a row without $id.`);
        await client.query(
          `INSERT INTO football."${table}" (id, payload, migrated_at)
           VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE
           SET payload = EXCLUDED.payload, migrated_at = NOW()`,
          [String(row.$id), JSON.stringify(row)],
        );
        written += 1;
      }

      const countResult = await client.query(`SELECT COUNT(*)::int AS count FROM football."${table}"`);
      const destinationCount = countResult.rows[0].count;
      summary.push({ table, source: source.rows.length, appwriteReportedTotal: source.expectedTotal, written, neonRows: destinationCount });
      console.log(`Verified ${table}: source=${source.rows.length}, reported=${source.expectedTotal}, Neon=${destinationCount}`);
      if (source.rows.length !== source.expectedTotal || destinationCount < source.rows.length) {
        throw new Error(`Count verification failed for ${table}; Appwrite data was not deleted or modified.`);
      }
    }

    console.log("MIGRATION_SUMMARY " + JSON.stringify(summary));
    console.log("Read-only migration complete. Appwrite remains unchanged; no source rows were deleted.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
