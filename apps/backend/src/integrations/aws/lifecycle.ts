export class TargetUnavailable extends Error {}
export class IneligibleState extends Error {}

export type DispatchOutcome =
  | { kind: "accepted"; requestId: string; transition?: "rebooting" }
  | { kind: "rejected" | "unknown" };
