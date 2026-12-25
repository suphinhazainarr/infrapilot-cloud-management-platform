const targets = {
  runtime: { user: "infrapilot_app", database: "infrapilot" },
  migration: { user: "infrapilot_migrator", database: "infrapilot" },
  test: { user: "infrapilot_test", database: "infrapilot_test" },
} as const;

// Only local TCP connections. pg query parameters can override host, user and other options.
export function localDatabaseUrl(value: string | undefined, purpose: keyof typeof targets) {
  if (!value) return null;
  const target = targets[purpose];
  const url = URL.parse(value);
  if (
    !url || url.href !== value || !["postgresql:", "postgres:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" || !url.port || url.port === "0" ||
    url.username !== target.user || url.pathname !== "/" + target.database ||
    /[?#]/.test(value) || !/^(?:[\w.~-]|%[\da-fA-F]{2})+$/.test(url.password)
  ) return null;

  try {
    const password = decodeURIComponent(url.password);
    if (!password.trim() || /\p{Cc}/u.test(password)) return null;
  } catch {
    return null;
  }
  return url.href;
}

export function readDatabaseConfig(source: NodeJS.ProcessEnv) {
  const url = localDatabaseUrl(source.DATABASE_URL, "runtime");
  return url ? { url } : null;
}

export type DatabaseConfig = ReturnType<typeof readDatabaseConfig>;

export function readMigrationConfig(source: NodeJS.ProcessEnv) {
  if (!source.MIGRATION_DATABASE_URL) return undefined;
  const url = localDatabaseUrl(source.MIGRATION_DATABASE_URL, "migration");
  if (!url) throw new Error("Invalid local MIGRATION_DATABASE_URL.");
  // The dedicated shadow database is the only target Prisma may rebuild for migrate dev.
  const shadow = new URL(url);
  shadow.pathname = "/infrapilot_shadow";
  return { url, shadowDatabaseUrl: shadow.href };
}
