import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { ActivityService } from "../modules/activity/activity.service.js";
import { parseActivity } from "../modules/activity/activity.validation.js";
import { requireApplicationUser } from "../modules/users/user.middleware.js";
import type { UserLookup } from "../modules/users/user.repository.js";

export function createActivityRouter(authenticate: RequestHandler, users: UserLookup, history?: ActivityService) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/", authenticate, requireApplicationUser(users), async (req, res) => {
    const user = req.applicationUser;
    if (!user) return res.status(403).json({ error: "Forbidden" });
    res.once("finish", () => console.info(JSON.stringify({
      time: new Date().toISOString(), actor: createHash("sha256").update(user.id).digest("hex"),
      action: "activity:read", resource: "history", outcome: res.statusCode,
    })));
    let filters;
    try {
      filters = parseActivity(req.originalUrl);
    } catch {
      return res.status(400).json({ error: "Invalid request" });
    }
    try {
      if (!history) throw Error();
      const result = await history(user, filters);
      if (!result) return res.status(403).json({ error: "Forbidden" });
      return res.json(result);
    } catch {
      return res.status(503).json({ error: "Activity unavailable" });
    }
  });
  return router;
}
