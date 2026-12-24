import { afterEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("pg", () => ({
  default: {
    Pool: class {
      query = query;
      on = () => {};
      end = async () => {};
    },
  },
}));
vi.mock("drizzle-orm/node-postgres", () => ({ drizzle: () => ({}) }));

const { connectDatabase } = await import("../src/db/connect.js");

describe("connectDatabase", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fails startup with a clear message when a configured database is unreachable", async () => {
    query.mockRejectedValue(new Error("connect ECONNREFUSED"));
    await expect(connectDatabase("postgresql://x@127.0.0.1:1/x")).rejects.toThrow(
      /DATABASE_URL is set but PostgreSQL is unreachable.*unset DATABASE_URL/,
    );
  });

  it("runs without a database when none is configured and none answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    query.mockRejectedValue(new Error("connect ECONNREFUSED"));
    await expect(connectDatabase(undefined)).resolves.toBeNull();
  });

  it("connects when the database answers", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    query.mockResolvedValue({ rows: [] });
    await expect(connectDatabase(undefined)).resolves.not.toBeNull();
  });
});
