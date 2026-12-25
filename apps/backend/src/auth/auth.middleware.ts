import type { RequestHandler, Response } from "express";
import type { AuthConfig } from "./auth.config.js";
import { createAccessTokenVerifier } from "./jwt.verifier.js";

function unauthorized(res: Response) {
  res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Unauthorized" });
}

function unavailable(res: Response) {
  res.status(503).json({ error: "Authentication unavailable" });
}

export function requireAuth(config: AuthConfig | null): RequestHandler {
  const verify = config && createAccessTokenVerifier(config);
  return async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Node's normalized headers can silently discard duplicate Authorization fields.
    const values = req.headersDistinct.authorization;
    if (values?.length !== 1) return unauthorized(res);
    const match = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(values[0]);
    if (!match) return unauthorized(res);
    if (!verify) return unavailable(res);

    try {
      const user = await verify(match[1]);
      if (!user) return unauthorized(res);
      req.user = user;
    } catch {
      return unavailable(res);
    }
    next();
  };
}
