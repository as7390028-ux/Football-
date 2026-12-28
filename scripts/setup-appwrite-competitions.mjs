const endpoint = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const projectId = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const databaseId = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const apiKey = process.env.APPWRITE_API_KEY;

if (!apiKey) throw new Error("Missing APPWRITE_API_KEY GitHub Actions secret.");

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
    const error = new Error(body.message || `Appwrite HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

const db = encodeURIComponent(databaseId);
const tableId = "competitions";
const tablePath = `/tablesdb/${db}/tables/${tableId}`;

async function main() {
  let tableExists = true;
  try {
    await request(tablePath);
    console.log("Table competitions already exists.");
  } catch (error) {
    if (error.status !== 404) throw error;
    tableExists = false;
  }

  if (!tableExists) {
    await request(`/tablesdb/${db}/tables`, {
      method: "POST",
      body: JSON.stringify({
        tableId,
        name: "Competitions",
        permissions: [],
        rowSecurity: false,
      }),
    });
    console.log("Created table competitions.");
  }

  const current = await request(`${tablePath}/columns`);
  const existing = new Set((current.columns || []).map((column) => column.key));

  const columns = [
    { key: "provider_id", type: "varchar", size: 64, required: true },
    { key: "name", type: "varchar", size: 120, required: true },
    { key: "country", type: "varchar", size: 80, required: false },
    { key: "code", type: "varchar", size: 32, required: false },
    { key: "season", type: "varchar", size: 16, required: true },
    { key: "active", type: "boolean", required: false, default: false },
  ];

  for (const column of columns) {
    if (existing.has(column.key)) {
      console.log(`Column ${column.key} already exists; skipping.`);
      continue;
    }
    const payload = {
      key: column.key,
      required: column.required,
    };
    if (column.type === "varchar") payload.size = column.size;
    if (column.type === "boolean") payload.default = column.default;

    await request(`${tablePath}/columns/${column.type}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    console.log(`Created column ${column.key}.`);
  }

  console.log("Setup complete. No rows were read, inserted, updated, or deleted.");
}

main().catch((error) => {
  console.error(error.message);
  if (error.status) console.error(`HTTP status: ${error.status}`);
  process.exitCode = 1;
});
