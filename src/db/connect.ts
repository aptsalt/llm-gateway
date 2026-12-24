import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

const { Pool } = pg;

export const DEFAULT_DATABASE_URL = "postgresql://gateway:gateway@localhost:5432/gateway";

/**
 * Connects to PostgreSQL and checks that it answers.
 * An explicitly configured database that is unreachable is a startup error.
 * With no DATABASE_URL, a missing database at the default address means "run without persistence".
 */
export async function connectDatabase(url: string | undefined) {
  const pool = new Pool({ connectionString: url || DEFAULT_DATABASE_URL, connectionTimeoutMillis: 5000 });

  // Without a listener, an error on an idle connection would end the process.
  pool.on("error", (error) => console.error("PostgreSQL connection error:", error.message));

  try {
    await pool.query("SELECT 1");
  } catch (error) {
    await pool.end().catch(() => {});
    const reason = error instanceof Error ? error.message || error.name : String(error);
    if (url) {
      throw new Error(
        `DATABASE_URL is set but PostgreSQL is unreachable (${reason}). Start the database, or unset DATABASE_URL to run without one.`,
      );
    }
    console.warn(
      "No PostgreSQL at the default address: running without a database. API keys are ignored and nothing is persisted.",
    );
    return null;
  }

  try {
    await pool.query("SELECT 1 FROM api_keys LIMIT 0");
    console.log("PostgreSQL connected");
  } catch {
    console.warn("PostgreSQL is reachable but the tables are missing: run `npm run db:push`.");
  }

  return { db: drizzle(pool), pool };
}
