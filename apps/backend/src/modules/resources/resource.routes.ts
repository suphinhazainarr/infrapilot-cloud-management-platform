import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { ResourceType } from "../../generated/prisma/client.js";
import { requireApplicationUser, requirePermission } from "../users/user.middleware.js";
import type { UserLookup } from "../users/user.repository.js";
import { AssignmentLookupUnavailable } from "./resource.repository.js";
import { DiscoveryUnavailable, type createResourceService } from "./resource.service.js";

export function createResourceRouter(
  authenticate: RequestHandler,
  lookup: UserLookup,
  service?: ReturnType<typeof createResourceService>,
) {
  const router = Router();
  const profile = requireApplicationUser(lookup);

  function list(type: ResourceType): RequestHandler {
    return async (req, res, next) => {
      if (!req.applicationUser) return res.status(403).json({ error: "Forbidden" });
      try {
        if (!service) throw new DiscoveryUnavailable();
        const result = await service.list(req.applicationUser, type);
        if (result === null) return res.status(403).json({ error: "Forbidden" });
        res.json(result);
      } catch (error) {
        if (error instanceof AssignmentLookupUnavailable || error instanceof DiscoveryUnavailable) {
          return res.status(503).json({ error: "Resources unavailable" });
        }
        next(new Error("Resource listing failed"));
      }
    };
  }

  function audit(type: ResourceType): RequestHandler {
    return (req, res, next) => {
      res.once("finish", () => {
        console.info(JSON.stringify({
          time: new Date().toISOString(), action: "list", resource: type,
          actor: req.user ? createHash("sha256").update(req.user.id).digest("hex") : null,
          outcome: res.statusCode,
        }));
      });
      next();
    };
  }

  router.get("/ec2", audit("EC2"), authenticate, profile, requirePermission("ec2:read"), list("EC2"));
  router.get("/rds", audit("RDS"), authenticate, profile, requirePermission("rds:read"), list("RDS"));
  return router;
}
