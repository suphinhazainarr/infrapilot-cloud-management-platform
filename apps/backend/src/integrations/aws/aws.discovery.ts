import { AwsCheckError } from "./aws.errors.js";

export const maxDiscoveryPages = 100;
const discoveryTimeoutMs = 30_000;

export const requiredDiscoveryTags = {
  ManagedBy: "InfraPilot",
  Environment: "Development",
} as const;

export function getEligibleTags(source: { Key?: string; Value?: string }[] | undefined) {
  const tags = new Map<string, string | null>();
  for (const { Key, Value } of source ?? []) {
    if (!Key) continue;
    if (tags.has(Key)) return null;
    tags.set(Key, Value ?? null);
  }
  for (const [key, value] of Object.entries(requiredDiscoveryTags)) {
    if (tags.get(key) !== value) return null;
  }
  return tags;
}

export async function withDiscoveryDeadline<T>(
  readInventory: (abortSignal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
  budgetMs = discoveryTimeoutMs,
): Promise<T> {
  // Also bound waits for credential providers that may outlast the SDK's transport timeout.
  const controller = new AbortController();
  parent?.throwIfAborted();
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", cancel, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    timer = setTimeout(() => controller.abort(new AwsCheckError("timeout")), Math.min(budgetMs, discoveryTimeoutMs));
  });

  try {
    return await Promise.race([readInventory(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", cancel);
  }
}
