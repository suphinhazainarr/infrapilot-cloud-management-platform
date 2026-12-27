import { createActivityRouter } from "./routes/activity.routes.js";
import type { ActivityService } from "./modules/activity/activity.service.js";
import { createOperationsRouter } from "./routes/operations.routes.js";
import type { OperationLookup } from "./modules/audit/operation.lookup.js";
import { createRdsLifecycleRouter } from "./routes/rds.lifecycle.routes.js";
import type { RdsLifecycleService } from "./modules/resources/rds.lifecycle.service.js";
import { createEc2LifecycleRouter } from "./routes/ec2.lifecycle.routes.js";
import type { Ec2LifecycleService } from "./modules/resources/ec2.lifecycle.service.js";
import { createResourceRouter } from "./modules/resources/resource.routes.js";
import type { createResourceService } from "./modules/resources/resource.service.js";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import type { AuthConfig } from "./auth/auth.config.js";
import { requireAuth } from "./auth/auth.middleware.js";
import { requireApplicationUser } from "./modules/users/user.middleware.js";
import { type UserLookup, UserStoreUnavailable } from "./modules/users/user.repository.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { healthRouter } from "./routes/health.routes.js";

export function createApp(auth: AuthConfig | null, lookup: UserLookup = async () => {
  throw new UserStoreUnavailable();
}, resources?: ReturnType<typeof createResourceService>, lifecycle?: Ec2LifecycleService, rds?: RdsLifecycleService,
operations?: OperationLookup, activity?: ActivityService) {
  const app = express();
  const authenticate = requireAuth(auth);

  app.disable("x-powered-by");
  app.use(helmet());
  app.use("/api/v1/activity", createActivityRouter(authenticate, lookup, activity));
  app.use("/api/v1/operations", createOperationsRouter(authenticate, lookup, operations));
  app.use("/api/v1/resources", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1/resources", createEc2LifecycleRouter(authenticate, lookup, lifecycle));
  app.use("/api/v1/resources", createRdsLifecycleRouter(authenticate, lookup, rds));
  app.use(express.json({ limit: "100kb" }));
  app.use("/api/v1/resources", createResourceRouter(authenticate, lookup, resources));
  app.use("/api/v1/health", healthRouter);
  app.use("/api/v1/auth", createAuthRouter(authenticate));
  app.get("/api/v1/users/me", authenticate, requireApplicationUser(lookup), (req, res) => {
    if (!req.applicationUser) throw new Error("Missing application identity");
    res.json({ user: req.applicationUser });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });
  app.use(handleError);
  return app;
}

const handleError: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  switch (err?.status) {
    case 400:
      return res.status(400).json({ error: "Bad request" });
    case 413:
      return res.status(413).json({ error: "Request body too large" });
    case 415:
      return res.status(415).json({ error: "Unsupported media type" });
    default:
      return res.status(500).json({ error: "Internal server error" });
  }
};
