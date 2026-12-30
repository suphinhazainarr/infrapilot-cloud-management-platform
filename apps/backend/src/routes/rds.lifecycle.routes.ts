import type { RequestHandler } from "express";
import type { RdsAction } from "../integrations/aws/rds/rds.lifecycle.js";
import type { RdsLifecycleService } from "../modules/resources/rds.lifecycle.service.js";
import type { UserLookup } from "../modules/users/user.repository.js";
import { validDbIdentifier } from "../integrations/aws/rds/rds.mapper.js";
import { lifecycleRouter } from "./lifecycle.routes.js";

export function createRdsLifecycleRouter(authenticate: RequestHandler, lookup: UserLookup, execute: RdsLifecycleService) {
  const { register, router } = lifecycleRouter<RdsAction>(authenticate, lookup, "dbInstanceIdentifier", validDbIdentifier,
    execute && ((actor, dbInstanceIdentifier, key, action) => execute({ actor, dbInstanceIdentifier, key, action, confirmed: true })));
  register("/rds/:dbInstanceIdentifier/start", "RDS_START");
  register("/rds/:dbInstanceIdentifier/stop", "RDS_STOP");
  register("/rds/:dbInstanceIdentifier/reboot", "RDS_REBOOT", execute?.rebootApproved);
  return router;
}
