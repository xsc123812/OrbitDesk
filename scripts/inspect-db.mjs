import Database from "better-sqlite3";
import path from "node:path";

const dbPath = process.env.AGENTHUB_DB_PATH ?? path.join(process.cwd(), "data", "agenthub.sqlite");

const db = new Database(dbPath, {readonly:true, fileMustExist:true});

for (const table of ["agents", "skills", "agent_skills"]) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = columns.length > 0;

  console.log(`\n[${table}] ${exists ? "exists" : "missing"}`);

  for (const column of columns) {
    const required = column.notnull ? " NOT NULL" : "";
    const defaultValue = column.dflt_value === null ? "" : ` DEFAULT ${column.dflt_value}`;
    console.log(`- ${column.name}: ${column.type}${required}${defaultValue}`);
  }
}

console.log("\n[built-in skills]");
console.table(db.prepare("SELECT slug, kind, version FROM skills WHERE kind = 'built-in' ORDER BY slug").all());

console.log("\n[built-in system agents]");
console.table(
  db
    .prepare("SELECT slug, name, platform, is_system FROM agents WHERE is_system = 1 ORDER BY slug")
    .all()
);

db.close();
