import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { withDiscoveryDeadline } from "../../integrations/aws/aws.discovery.js";
import { batchSize } from "../audit/audit.reconciliation.repository.js";

type Page = { requestId: string; ageMs: number };
type Repository<Row, State> = {
  list(scope: EnabledAwsConfig, cursor?: string): Promise<Row[]>;
  expire(row: Row): Promise<unknown>;
  succeed(row: Row, state: State): Promise<unknown>;
};

export function createObserver<Row extends Page, State extends string, Clients extends { destroy(): void }>(
  label: "EC2" | "RDS", scope: EnabledAwsConfig, repository: Repository<Row, State>,
  open: (scope: EnabledAwsConfig, signal: AbortSignal) => Promise<Clients>,
  now: () => number, windowMs: number, eligible: (row: Row) => boolean,
  inspect: (row: Row, clients: Clients, signal: AbortSignal) => Promise<State | undefined>,
) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  let cursor: string | undefined;

  async function observe(row: Row, started: number, getReaders: () => Promise<Clients>) {
    if (signal.aborted || !eligible(row) ||
        !Number.isFinite(row.ageMs) || row.ageMs < 0) return;
    // Only PostgreSQL's clock can expire a row. If a read crosses the
    // deadline, discard it and recheck persisted age on the next pass.
    if (row.ageMs >= windowMs) {
      await repository.expire(row);
      return;
    }
    const remaining = () => windowMs - row.ageMs - (now() - started);
    if (remaining() <= 0) return;
    const readers = await getReaders();
    const budget = remaining();
    if (signal.aborted || budget <= 0) return;
    const observed = await withDiscoveryDeadline(
      abort => inspect(row, readers, abort),
      signal, Math.ceil(budget),
    );
    if (observed && !signal.aborted && remaining() > 0) await repository.succeed(row, observed);
  }

  async function cycle() {
    const started = now();
    const rows = await repository.list(scope, cursor);
    // Rotate through pages even when the first batch never reaches its target.
    cursor = rows.length === batchSize ? rows.at(-1)?.requestId : undefined;
    let clients: Promise<Clients> | undefined;
    try {
      await Promise.all(rows.map(async row => {
        try {
          await observe(row, started, () => clients ??= open(scope, signal));
        } catch {
          // Includes lost compare-and-set races. Never guess a second outcome.
          if (!signal.aborted) console.warn(label + " observation could not be confirmed.");
        }
      }));
    } finally {
      (await clients)?.destroy();
    }
  }

  function run() {
    if (signal.aborted) return Promise.resolve();
    return active ??= cycle().catch(() => {
      if (!signal.aborted) console.warn(label + " reconciliation cycle unavailable.");
    }).finally(() => { active = undefined; });
  }

  return {
    run,
    start() {
      if (timer || signal.aborted) return;
      timer = setInterval(run, 15_000);
      timer.unref();
      void run();
    },
    async stop() {
      clearInterval(timer);
      shutdown.abort();
      await active;
    },
  };
}
