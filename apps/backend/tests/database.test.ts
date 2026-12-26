import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { createApp } from "../src/app.js";
import { readEnv } from "../src/config/env.js";
import { createDatabase } from "../src/database/database.client.js";
import {
  localDatabaseUrl, readDatabaseConfig, readMigrationConfig,
} from "../src/database/database.config.js";
import { runDatabaseCheck } from "../src/scripts/check-db.js";
import { createUserLookup, UserStoreUnavailable } from "../src/modules/users/user.repository.js";
import { PrismaClient } from "../src/generated/prisma/client.js";

test("the Prisma adapter maps a missing column grant to an unavailable lookup without connecting", async (t) => {
  const adapter = new PrismaPg({});
  const driver = await adapter.connect();
  t.mock.method(adapter, "connect", async () => driver);
  const query = t.mock.method(driver.underlyingDriver(), "query", async () => {
    throw Object.assign(new Error("private permission detail"), { code: "42501", severity: "ERROR", length: 70 });
  });
  const client = new PrismaClient({ adapter });
  t.after(() => client.$disconnect());
  await assert.rejects(createUserLookup(() => client)("sample"), UserStoreUnavailable);
  assert.equal(query.mock.callCount(), 1);
});

test("a missing subject performs one projected read and never creates a profile", async (t) => {
  const query = t.mock.fn(async (_sql: TemplateStringsArray, _value: string) => []);
  const lookup = createUserLookup(() => ({ $queryRaw: query as unknown as PrismaClient["$queryRaw"] }));
  assert.equal(query.mock.callCount(), 0);
  assert.equal(await lookup("Case-Sensitive"), null);
  assert.equal(query.mock.callCount(), 1);
  const [sql, value] = query.mock.calls[0].arguments;
  assert.equal(value, "Case-Sensitive");
  assert.match(sql.join("?"), /SELECT u.id, u.status::text AS status, r.name, p.code/);
  assert.match(sql.join("?"), /WHERE u.cognito_sub = \?/);
});

// URL fixtures only. Unit tests never open a database connection.
const runtime = "postgresql://infrapilot_app:test%40only@127.0.0.1:5433/infrapilot";
const migration = runtime.replace("infrapilot_app", "infrapilot_migrator");
const isolated = "postgresql://infrapilot_test:test%40only@127.0.0.1:55432/infrapilot_test";
const source = { DATABASE_URL: runtime };

test("runtime configuration accepts only the local application login and database", () => {
  assert.deepEqual(readEnv(source).database, { url: runtime });
  assert.deepEqual(readDatabaseConfig({ DATABASE_URL: runtime.replace("postgresql:", "postgres:") }),
    { url: runtime.replace("postgresql:", "postgres:") });
  assert.equal(readEnv({}).database, null);
  assert.equal(readDatabaseConfig({ MIGRATION_DATABASE_URL: migration }), null);
  for (const invalid of [
    "", "not a URL", runtime.replace("postgresql:", "https:"), runtime + "#fragment",
    runtime.replace("127.0.0.1", "remote.invalid"), runtime.replace("127.0.0.1", "localhost"),
    runtime.replace("5433", "0"), runtime.replace("5433", "65536"), runtime.replace(":5433", ""),
    runtime.replace("test%40only", ""), runtime.replace("test%40only", "%20"),
    runtime.replace("test%40only", "%00"), runtime.replace("test%40only", "%C0%AF"),
    runtime.replace("test%40only", "bad%"), runtime.replace("infrapilot_app", "infrapilot_admin"),
    runtime + "_shadow", runtime + "?host=remote.invalid", runtime + "?user=infrapilot_admin",
    migration, isolated,
  ]) assert.equal(readDatabaseConfig({ DATABASE_URL: invalid }), null);
});

test("migration configuration fixes the shadow target and never falls back to the runtime URL", () => {
  assert.equal(readMigrationConfig(source), undefined);
  assert.deepEqual(readMigrationConfig({ MIGRATION_DATABASE_URL: migration }), {
    url: migration, shadowDatabaseUrl: migration + "_shadow",
  });
  for (const value of [runtime, isolated, migration + "_shadow", migration + "?host=remote.invalid"]) {
    assert.throws(() => readMigrationConfig({ MIGRATION_DATABASE_URL: value }), {
      message: "Invalid local MIGRATION_DATABASE_URL.",
    });
  }
});

test("integration checks require an isolated local database and dedicated login", () => {
  assert.equal(localDatabaseUrl(isolated, "test"), isolated);
  for (const value of [undefined, runtime, migration, isolated.replace("127.0.0.1", "remote.invalid"),
    isolated.replace("/infrapilot_test", "/infrapilot"), isolated + "?dbname=infrapilot"]) {
    assert.equal(localDatabaseUrl(value, "test"), null);
  }
});

test("an unconfigured database can shut down unused and fails closed on access", async () => {
  const db = createDatabase(null);
  await db.disconnect();
  assert.throws(db.getClient, { message: "Local database configuration is missing or invalid." });
});

test("the process reuses one lazy Prisma Client and tolerates repeated shutdown", async (t) => {
  const connect = t.mock.method(PrismaPg.prototype, "connect", () => assert.fail("Unexpected connection"));
  const db = createDatabase(readDatabaseConfig(source));
  const client = db.getClient();
  assert.equal(db.getClient(), client);
  await db.disconnect();
  await db.disconnect();
  assert.equal(connect.mock.callCount(), 0);
});

test("missing or invalid configuration exits 2 without initializing a client or logging a URL", async () => {
  for (const DATABASE_URL of [undefined, "", migration, "bad-url-private-value"]) {
    const lines: string[] = [];
    const code = await runDatabaseCheck({ DATABASE_URL },
      () => assert.fail("Unexpected database initialization"), (line) => lines.push(line));
    assert.equal(code, 2);
    assert.deepEqual(lines, ["Database configuration: missing or invalid. Check the local DATABASE_URL."]);
  }
});

test("the diagnostic runs only SELECT 1, disconnects and reports success with exit 0", async () => {
  const events: string[] = [];
  const code = await runDatabaseCheck(source, (config) => {
    assert.deepEqual(config, { url: runtime });
    return {
      getClient: () => ({
        async $queryRaw(sql) {
          assert.deepEqual([...sql], ["SELECT 1 AS ok"]);
          events.push("query");
          return [{ ok: 1 }];
        },
      }),
      async disconnect() { events.push("disconnect"); },
    };
  }, (line) => events.push(line));
  assert.equal(code, 0);
  assert.deepEqual(events, [
    "Database configuration: valid", "query", "disconnect",
    "PostgreSQL connection: successful", "Database query: successful",
  ]);
});

for (const failure of ["factory", "initialization", "connection", "unexpected result", "cleanup"]) {
  test(`diagnostic sanitizes ${failure} failure, performs cleanup and exits 1`, async () => {
    const lines: string[] = [];
    let disconnects = 0;
    const privateError = new Error("Private query and credentials " + runtime);
    const code = await runDatabaseCheck(source, () => {
      if (failure === "factory") throw privateError;
      return {
        getClient() {
          if (failure === "initialization") throw privateError;
          return {
            async $queryRaw() {
              if (failure === "connection") throw privateError;
              return failure === "unexpected result" ? [] : [{ ok: 1 }];
            },
          };
        },
        async disconnect() {
          disconnects++;
          if (failure === "cleanup") throw privateError;
        },
      };
    }, (line) => lines.push(line));
    assert.equal(code, 1);
    assert.equal(disconnects, failure === "factory" ? 0 : 1);
    assert.deepEqual(lines, [
      "Database configuration: valid", "PostgreSQL check: failed",
      "Verify the local database service and configuration.",
    ]);
  });
}

test("public liveness works with no database and discloses no database status", async (t) => {
  const env = readEnv({ DATABASE_URL: "" });
  const server = createServer(createApp(env.auth));
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", service: "infrapilot-api" });
});
