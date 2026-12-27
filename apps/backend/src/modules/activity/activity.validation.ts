import { AuditOperationStatus } from "../../generated/prisma/enums.js";
import { uuid } from "../audit/audit.validation.js";

export type Cursor = { requestedAt: Date; requestId: string };
export function encodeCursor(row: Cursor) {
  return Buffer.from(row.requestedAt.toISOString() + "|" + row.requestId).toString("base64url");
}

function timestamp(value: string) {
  if (!/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) throw Error();
  const date = new Date(value);
  if (date.toISOString() !== value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z")) throw Error();
  return date;
}

function decodeCursor(value: string) {
  if (!/^[\w-]{82}$/.test(value)) throw Error();
  const [time, requestId] = Buffer.from(value, "base64url").toString().split("|");
  const cursor = { requestedAt: timestamp(time), requestId };
  if (!uuid.test(requestId) || encodeCursor(cursor) !== value) throw Error();
  return cursor;
}

const keys = ["resourceType", "action", "status", "search", "from", "to", "limit", "cursor"];

export function parseActivity(url: string) {
  if (url.length > 1024) throw Error();
  const query = new URLSearchParams(url.split("?").slice(1).join("?"));
  for (const [key, value] of query) {
    if (!keys.includes(key) || !value || query.getAll(key).length !== 1) throw Error();
  }
  const resourceType = query.get("resourceType");
  const action = query.get("action")?.toUpperCase();
  const status = query.get("status");
  const search = query.get("search")?.trim();
  const limit = query.get("limit") ?? "20";
  if ((resourceType && !["EC2", "RDS"].includes(resourceType)) ||
      (action && !["START", "STOP", "REBOOT"].includes(action)) ||
      (status && !Object.hasOwn(AuditOperationStatus, status)) ||
      (search !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,63}$/.test(search)) ||
      !/^(?:[1-9]\d?|100)$/.test(limit)) throw Error();
  const from = query.has("from") ? timestamp(query.get("from")!) : undefined;
  const to = query.has("to") ? timestamp(query.get("to")!) : undefined;
  if (from && to && from >= to) throw Error();
  const cursor = query.has("cursor") ? decodeCursor(query.get("cursor")!) : undefined;
  return { resourceType, action, status, search, from, to, limit: Number(limit), cursor };
}

export type ActivityFilters = ReturnType<typeof parseActivity>;
