import type { AuthenticatedUser } from "../auth/auth.types.js";
import type { ApplicationUser } from "../modules/users/user.middleware.js";

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      applicationUser?: ApplicationUser;
    }
  }
}
