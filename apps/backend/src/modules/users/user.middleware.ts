import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { type UserLookup, UserStoreUnavailable } from "./user.repository.js";
import { isPermission, type Permission, type Role } from "./permissions.js";

// Only middleware-created profiles carry this marker. JSON cannot supply symbol keys.
const verifiedProfile = Symbol("verifiedProfile");

export type ApplicationUser = {
  readonly [verifiedProfile]: true;
  readonly id: string;
  readonly status: "ACTIVE";
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export function isVerifiedProfile(profile: ApplicationUser | undefined): profile is ApplicationUser {
  return profile?.[verifiedProfile] === true;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireApplicationUser(lookup: UserLookup): RequestHandler {
  return async (req, res, next) => {
    const subject = req.user?.id;
    if (!subject) return res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Unauthorized" });

    const actor = createHash("sha256").update(subject).digest("hex");
    function audit(outcome: string) {
      console.info(JSON.stringify({
        time: new Date().toISOString(), action: "access", resource: "application-profile",
        actor, outcome,
      }));
    }

    try {
      const profile = await lookup(subject);
      if (profile?.status !== "ACTIVE" || typeof profile.id !== "string" || !uuid.test(profile.id)) {
        audit("denied");
        return res.status(403).json({ error: "Forbidden" });
      }
      req.applicationUser = {
        [verifiedProfile]: true,
        id: profile.id, status: profile.status,
        roles: profile.roles, permissions: profile.permissions,
      };
    } catch (error) {
      if (error instanceof UserStoreUnavailable) {
        audit("unavailable");
        return res.status(503).json({ error: "Application access unavailable" });
      }
      audit("error");
      return res.status(500).json({ error: "Internal server error" });
    }
    audit("allowed");
    next();
  };
}

export function requirePermission(required: Permission): RequestHandler {
  return (req, res, next) => {
    const subject = req.user?.id;
    if (!subject) return res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Unauthorized" });
    const profile = req.applicationUser;
    const known = isPermission(required);
    const allowed = known && profile?.status === "ACTIVE" && profile.permissions.includes(required);
    console.info(JSON.stringify({
      time: new Date().toISOString(), action: known ? required : "unknown", resource: "permission",
      actor: createHash("sha256").update(subject).digest("hex"), outcome: allowed ? "allowed" : "denied",
    }));
    if (!allowed) return res.status(403).json({ error: "Forbidden" });
    next();
  };
}
