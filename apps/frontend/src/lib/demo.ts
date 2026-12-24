export const environments = ["Production", "Staging", "Development"] as const;

export type DemoResource = {
  name: string;
  type: "EC2" | "RDS";
  environment: (typeof environments)[number];
  status: "running" | "stopped";
};

export const demoResources = [
  { name: "web-server-01", type: "EC2", environment: "Production", status: "running" },
  { name: "app-db-primary", type: "RDS", environment: "Production", status: "running" },
  { name: "api-server-02", type: "EC2", environment: "Staging", status: "stopped" },
  { name: "worker-node-01", type: "EC2", environment: "Production", status: "running" },
  { name: "analytics-db", type: "RDS", environment: "Staging", status: "running" },
  { name: "dev-sandbox", type: "EC2", environment: "Development", status: "stopped" },
  { name: "web-server-02", type: "EC2", environment: "Production", status: "running" },
  { name: "reporting-db", type: "RDS", environment: "Production", status: "running" },
  { name: "build-worker", type: "EC2", environment: "Development", status: "running" },
  { name: "test-db", type: "RDS", environment: "Development", status: "stopped" },
  { name: "api-server-01", type: "EC2", environment: "Production", status: "running" },
  { name: "web-preview", type: "EC2", environment: "Staging", status: "running" },
] as const satisfies readonly DemoResource[];

// Illustrative observations in a fixed snapshot, never results of user actions.
type DemoEvent = {
  resource: (typeof demoResources)[number]["name"];
  kind: "cpu" | "backup" | "idle" | "storage" | "maintenance";
  age: string;
};

export const demoActivity: DemoEvent[] = [
  { resource: "web-server-01", kind: "cpu", age: "2 min ago" },
  { resource: "app-db-primary", kind: "backup", age: "15 min ago" },
  { resource: "build-worker", kind: "idle", age: "42 min ago" },
  { resource: "analytics-db", kind: "storage", age: "1 hr ago" },
  { resource: "worker-node-01", kind: "maintenance", age: "3 hr ago" },
];
