const endpoint = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const projectId = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const databaseId = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const apiKey = process.env.APPWRITE_API_KEY;

if (!apiKey) {
  throw new Error("Missing APPWRITE_API_KEY GitHub Actions secret.");
}

const headers = {
  "Content-Type": "application/json",
  "X-Appwrite-Project": projectId,
  "X-Appwrite-Key": apiKey,
  "X-Appwrite-Response-Format": "2.8.0",
};

async function request(path, options = {}) {
  const response = await fetch(`${endpoint}${path}`, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(body.message || `Appwrite request failed: HTTP ${response.status}`);
    error.code = body.code;
    error.status = response.status;
    throw error;
  }
  return body;
}

async function main() {
  const tablePath = `/tablesdb/${encodeURIComponent(databaseId)}/tables/competitions`;

  try {
    await request(tablePath);
    console.log("Table 'competitions' already exists. No changes made.");
    return;
  } catch (error) {
    if (error.status !== 404) throw error;
  }

  const columns = [
    { key: "provider_id", type: "varchar", size: 64, required: true },
    { key: "name", type: "varchar", size: 120, required: true },
    { key: "country", type: "varchar", size: 80, required: false },
    { key: "code", type: "varchar", size: 32, required: false },
    { key: "season", type: "varchar", size: 16, required: true },
    { key: "active", type: "boolean", required: true, default: true },
  ];

  const created = await request(`/tablesdb/${encodeURIComponent(databaseId)}/tables`, {
    method: "POST",
    body: JSON.stringify({
      tableId: "competitions",
      name: "Competitions",
      columns,
      permissions: [],
    }),
  });

  console.log(`Created table: ${created.$id || "competitions"}`);
  console.log("Columns created: provider_id, name, country, code, season, active");
  console.log("No rows were read, inserted, updated, or deleted.");
}

main().catch((error) => {
  console.error(error.message);
  if (error.status) console.error(`HTTP status: ${error.status}`);
  process.exitCode = 1;
});
