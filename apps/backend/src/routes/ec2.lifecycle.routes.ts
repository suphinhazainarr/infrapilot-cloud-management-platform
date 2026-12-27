import type { RequestHandler } from "express";
import type { Ec2Action } from "../integrations/aws/ec2/ec2.lifecycle.js";
import type { Ec2LifecycleService } from "../modules/resources/ec2.lifecycle.service.js";
import type { UserLookup } from "../modules/users/user.repository.js";
import { validResourceId } from "../modules/resources/identity.js";
import { lifecycleRouter } from "./lifecycle.routes.js";

export function createEc2LifecycleRouter(authenticate: RequestHandler, lookup: UserLookup, execute: Ec2LifecycleService) {
  const { register, router } = lifecycleRouter<Ec2Action>(authenticate, lookup, "instanceId", id => validResourceId("EC2", id),
    execute && ((actor, instanceId, key, action) => execute({ actor, instanceId, key, action, confirmed: true })));
  register("/ec2/:instanceId/start", "EC2_START");
  register("/ec2/:instanceId/stop", "EC2_STOP");
  register("/ec2/:instanceId/reboot", "EC2_REBOOT", execute?.rebootApproved);
  return router;
}
