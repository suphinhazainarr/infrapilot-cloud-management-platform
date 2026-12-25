import { Router, type RequestHandler } from "express";

export function createAuthRouter(authenticate: RequestHandler) {
  const router = Router();
  router.get("/me", authenticate, (req, res) => {
    if (!req.user) throw new Error("Missing authenticated identity");
    res.json({ user: { id: req.user.id } });
  });
  return router;
}
