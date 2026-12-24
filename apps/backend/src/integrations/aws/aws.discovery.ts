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
): Promise<T> {
  // Also bound waits for credential providers that may outlast the SDK's transport timeout.
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new AwsCheckError("timeout");
      controller.abort(error);
      reject(error);
    }, discoveryTimeoutMs);
  });

  try {
    return await Promise.race([readInventory(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
