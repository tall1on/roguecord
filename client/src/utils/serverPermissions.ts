// The server's own rules, so that both sides always come to the same answer.
export * from '../../../server/src/permissions'
export {
  normalizeServerRolePermissions as normalizeServerPermissions,
  roleHasPermission as roleHasServerPermission,
  userHasPermission as userHasServerPermission
} from '../../../server/src/permissions'
