import type { readEnv } from "../../config/env.js";
import { Prisma, type PrismaClient, type ResourceType } from "../../generated/prisma/client.js";
import { createObservationClients, createRdsObservationClients } from "../../integrations/aws/aws.clients.js";
import { withDiscoveryDeadline } from "../../integrations/aws/aws.discovery.js";
import { inspectTarget } from "../../integrations/aws/ec2/ec2.lifecycle.js";
import { ec2RebootVerificationReady } from "../../integrations/aws/ec2/reboot.js";
import { isDiscoveredEc2 } from "../../integrations/aws/ec2/ec2.service.js";
import type { Ec2InstanceDto } from "../../integrations/aws/ec2/ec2.types.js";
import { requireEligible } from "../../integrations/aws/rds/rds.lifecycle.js";
import { describeRdsTarget, isDiscoveredRds } from "../../integrations/aws/rds/rds.service.js";
import type { RdsInstanceDto } from "../../integrations/aws/rds/rds.types.js";
import { isVerifiedProfile, type ApplicationUser } from "../users/user.middleware.js";
import { validScope } from "./identity.js";
import { eligibleInScope } from "./resource.filter.js";

type Item = Ec2InstanceDto | RdsInstanceDto;
type Action = "start" | "stop" | "reboot";
type Decision = { enabled: boolean; allowedActions: Action[]; busy: boolean | null };
type Row = { id: string; busy: boolean; start: boolean; stop: boolean; reboot: boolean };
type Settings = Pick<ReturnType<typeof readEnv>, "aws" | "nodeEnv" | "lifecycleEnabled" |
  "reconciliationEnabled" | "rdsReconciliationEnabled"> & { ec2RebootApproved?: boolean; rdsRebootApproved?: boolean };

export function unavailable(): Decision {
  return { enabled: false, allowedActions: [], busy: null };
}

const readers = { EC2: createObservationClients, RDS: createRdsObservationClients };

export function createCapabilities(env: Settings, getClient: () => Pick<PrismaClient, "$queryRaw">, open = readers) {
  return async (user: ApplicationUser, type: ResourceType, items: Item[]) => {
    const decisions = items.map(unavailable);
    const config = env.aws;
    const service = type === "EC2" ? "ec2" : "rds";
    if (!items.length || items.length > 500 || !isVerifiedProfile(user) || user.status !== "ACTIVE" ||
        !user.permissions.includes(`${service}:read`) || !config.enabled || !validScope(config) ||
        config.profile !== "infrapilot-dev" || env.nodeEnv !== "development") return decisions;
    const ids = items.map(item => "instanceId" in item ? item.instanceId : item.dbiResourceId);
    if (new Set(ids).size !== ids.length) return decisions;

    // One fresh assignment and grant snapshot. An absent row never means idle.
    let rows: Row[];
    try {
      rows = await getClient().$queryRaw<Row[]>(Prisma.sql`
        SELECT m.aws_resource_id AS id,
          EXISTS (SELECT 1 FROM public.audit_operations o WHERE o.managed_resource_id = m.id
            AND o.status IN ('REQUESTED','IN_PROGRESS','ACCEPTED','UNKNOWN')) AS busy,
          bool_or(r.name IN ('ADMIN','OPERATOR') AND p.code = ${service + ":start"}) AS start,
          bool_or(r.name IN ('ADMIN','OPERATOR') AND p.code = ${service + ":stop"}) AS stop,
          bool_or(r.name IN ('ADMIN','OPERATOR') AND p.code = ${service + ":reboot"}) AS reboot
        FROM public.users u
        JOIN public.user_resource_assignments a ON a.user_id = u.id
        JOIN public.managed_resources m ON m.id = a.resource_id
        JOIN public.user_roles ur ON ur.user_id = u.id
        JOIN public.roles r ON r.id = ur.role_id
        JOIN public.role_permissions rp ON rp.role_id = r.id
        JOIN public.permissions p ON p.id = rp.permission_id
        WHERE u.id = ${user.id}::uuid AND u.status = 'ACTIVE'
          AND m.aws_account_id = ${config.expectedAccountId} AND m.region = ${config.region}
          AND m.resource_type = ${type}::public.resource_type
          AND m.aws_resource_id IN (${Prisma.join(ids)})
        GROUP BY m.id, m.aws_resource_id
        HAVING bool_or(p.code = ${service + ":read"})`);
      if (!Array.isArray(rows) || new Set(rows.map(row => row.id)).size !== rows.length) return decisions;
    } catch {
      return decisions;
    }
    const byId = new Map(rows.map(row => [row.id, row]));
    const enabled = env.lifecycleEnabled === true &&
      (type === "EC2" ? env.reconciliationEnabled : env.rdsReconciliationEnabled) === true;
    const jobs: { index: number; action: Action }[] = [];
    items.forEach((item, index) => {
      const row = byId.get(ids[index]);
      const ec2 = "instanceId" in item;
      if (!row || typeof row.busy !== "boolean" || !eligibleInScope(config, item) ||
          !(ec2 ? type === "EC2" && isDiscoveredEc2(item) : type === "RDS" && isDiscoveredRds(item))) return;
      decisions[index].busy = row.busy;
      if (!enabled || row.busy || !user.roles.some(role => role === "ADMIN" || role === "OPERATOR")) return;
      const state = ec2 ? item.state : item.status;
      if (!ec2 && (item.engine !== "postgres" || item.multiAz !== false || !item.dbInstanceArn)) return;
      const reboot = ec2 ? env.ec2RebootApproved === true && ec2RebootVerificationReady() : env.rdsRebootApproved;
      if (state === (ec2 ? "running" : "available") && reboot === true &&
          row.reboot === true && user.permissions.includes(`${service}:reboot`)) {
        jobs.push({ index, action: "reboot" });
      }
      const action = state === "stopped" ? "start" : state === (ec2 ? "running" : "available") ? "stop" : null;
      if (!action || row[action] !== true || !user.permissions.includes(`${service}:${action}`)) return;
      jobs.push({ index, action });
    });
    if (!jobs.length) return decisions;

    // Share pinned read-only clients, three workers and a single deadline across this response.
    try {
      await withDiscoveryDeadline(async signal => {
        const clients = await open[type](config, signal);
        const worker = async () => {
          while (!signal.aborted && jobs.length) {
            const { index, action } = jobs.shift()!;
            const item = items[index];
            try {
              const start = action === "start";
              if ("instanceId" in item && "ec2" in clients) {
                const operation = action === "reboot" ? "EC2_REBOOT" : start ? "EC2_START" : "EC2_STOP";
                await inspectTarget(config, clients, item.instanceId, operation, signal);
              } else if (!("instanceId" in item) && "rds" in clients) {
                const current = await describeRdsTarget(config, clients, { identifier: item.dbInstanceIdentifier }, signal);
                if (!current || current.dbiResourceId !== item.dbiResourceId) continue;
                requireEligible(current, action === "reboot" ? "RDS_REBOOT" : start ? "RDS_START" : "RDS_STOP");
              } else continue;
              if (!signal.aborted) {
                decisions[index].enabled = true;
                decisions[index].allowedActions.push(action);
              }
            } catch {
              // Missing safety evidence affects only this card. Never log provider details.
            }
          }
        }
        try {
          await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
        } finally {
          clients.destroy();
        }
      }, undefined, 6_000);
    } catch {
      // Unavailable credentials or deadline. Preserve verified reads and known reservations.
    }
    return decisions;
  };
}
