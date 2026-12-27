import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { OperationLookup } from "../modules/audit/operation.lookup.js";
import { uuid } from "../modules/audit/audit.validation.js";
import { requireApplicationUser } from "../modules/users/user.middleware.js";
import type { UserLookup } from "../modules/users/user.repository.js";

export function createOperationsRouter(authenticate: RequestHandler, users: UserLookup, lookup?: OperationLookup) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  }, authenticate, requireApplicationUser(users));

  function read(collection: boolean): RequestHandler {
    return async (req, res) => {
      const user = req.applicationUser;
      const id = req.params.requestId;
      if (!user) return res.status(403).json({ error: "Forbidden" });
      res.once("finish", () => console.info(JSON.stringify({
        time: new Date().toISOString(), actor: createHash("sha256").update(user.id).digest("hex"), action: "operations:read",
        resource: collection ? "unresolved" : "receipt", outcome: res.statusCode,
      })));
      if (req.originalUrl.includes("?") || (!collection && (typeof id !== "string" || !uuid.test(id)))) {
        return res.status(400).json({ error: "Invalid request" });
      }
      try {
        const result = await lookup?.(user, collection ? undefined : String(id));
        if (!result) throw new Error();
        if (collection) return res.json(result);
        const receipt = result.operations[0];
        if (!receipt) return res.status(404).json({ error: "Operation unavailable" });
        return res.json(receipt);
      } catch {
        return res.status(503).json({ error: "Operations unavailable" });
      }
    };
  }
  router.get("/unresolved", read(true));
  router.get("/:requestId", read(false));
  return router;
}
