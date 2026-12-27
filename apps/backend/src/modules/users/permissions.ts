export const roleNames = ["ADMIN", "OPERATOR", "VIEWER"] as const;
export const permissionCodes = [
  "activity:readown", "activity:readall",
  "ec2:read", "ec2:start", "ec2:stop", "ec2:reboot",
  "rds:read", "rds:start", "rds:stop", "rds:reboot",
  "metrics:read", "users:read", "users:manage", "roles:assign", "resources:assign",
] as const;

export type Role = typeof roleNames[number];
export type Permission = typeof permissionCodes[number];

export function isPermission(value: unknown): value is Permission {
  return permissionCodes.some(code => code === value);
}

function isRole(value: unknown): value is Role {
  return roleNames.some(name => name === value);
}

export type AccessRow = {
  id: string;
  status: string;
  name: string | null;
  code: string | null;
};

export function resolveAccess(rows: AccessRow[]) {
  const user = rows[0];
  if (!user || user.status !== "ACTIVE") return null;

  const roles = new Set<Role>();
  const permissions = new Set<Permission>();
  for (const { name, code } of rows) {
    // A left join preserves users without roles and roles without permissions.
    if (name === null && code === null) continue;
    if (!isRole(name)) return null;
    roles.add(name);
    if (code === null) continue;
    if (!isPermission(code)) return null;
    permissions.add(code);
  }
  return {
    id: user.id, status: user.status,
    roles: [...roles].sort(), permissions: [...permissions].sort(),
  };
}
