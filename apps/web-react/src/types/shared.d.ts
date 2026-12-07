declare module '@shared/roles.js' {
  export const Roles: Record<string, string>;
  export const Permissions: Record<string, string>;
  export const RolePermissions: Record<string, string[]>;
  export function hasPermission(userRoles: string[] | undefined, permission: string): boolean;
}
