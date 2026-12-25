import assert from "node:assert/strict";
import { test } from "node:test";
import { createDatabase } from "../src/database/database.client.js";
import { localDatabaseUrl } from "../src/database/database.config.js";

// Opt in with db:test:integration. Never fall back to DATABASE_URL or load a .env file.
test("a disposable PostgreSQL database exposes the migrated User model", async () => {
  const url = localDatabaseUrl(process.env.TEST_DATABASE_URL, "test");
  assert.ok(url, "Provide a dedicated local infrapilot_test login and database in TEST_DATABASE_URL.");
  const database = createDatabase({ url });
  try {
    const client = database.getClient();
    const [target] = await client.$queryRaw<{ isolated: boolean }[]>`
      SELECT current_database() = 'infrapilot_test' AND current_user = 'infrapilot_test' AS isolated
    `;
    assert.equal(target?.isolated, true);
    // Exercise all generated column mappings without returning or changing a profile.
    await client.user.aggregate({
      _count: { id: true, cognitoSub: true, status: true, createdAt: true, updatedAt: true },
    });
  } catch {
    assert.fail("Isolated PostgreSQL or user schema check failed.");
  } finally {
    await database.disconnect();
  }
});
