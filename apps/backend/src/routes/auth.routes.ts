import { Router } from "express";
import type { AuthConfig } from "../auth/auth.config.js";
import { requireAuth } from "../auth/auth.middleware.js";

export function createAuthRouter(config: AuthConfig | null) {
  const router = Router();
  router.get("/me", requireAuth(config), (req, res) => {
    if (!req.user) throw new Error("Missing authenticated identity");
    res.json({ user: { id: req.user.id } });
  });
  return router;
}
