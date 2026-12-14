export const MODULES = [
  'school-settings',
  'user-management',
  'admissions',
  'student-records',
  'staff-management',
  'attendance',
  'timetable',
  'exams',
  'report-cards',
  'homework',
  'finance',
  'library',
  'inventory',
  'procurement',
  'hostel',
  'transport',
  'medical',
  'communication',
  'reports-analytics',
  'voting',
] as const;

export const ACTIONS = [
  'create',
  'view',
  'update',
  'delete',
  'approve',
  'export',
  'print',
  'manage',
] as const;

export type Module = (typeof MODULES)[number];
export type Action = (typeof ACTIONS)[number];

/** `module:action` string, e.g. "exams:update" */
export type PermissionKey = `${Module}:${Action}`;

export const ROLE_KEYS = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ORGANIZATION_ADMIN: 'ORGANIZATION_ADMIN',
  DIRECTOR: 'DIRECTOR',
  PRINCIPAL: 'PRINCIPAL',
  DEPUTY_PRINCIPAL: 'DEPUTY_PRINCIPAL',
  BURSAR: 'BURSAR',
  ACCOUNTANT: 'ACCOUNTANT',
  HOD: 'HOD',
  TEACHER: 'TEACHER',
  CLASS_TEACHER: 'CLASS_TEACHER',
  LIBRARIAN: 'LIBRARIAN',
  NURSE: 'NURSE',
  STOREKEEPER: 'STOREKEEPER',
  TRANSPORT_COORDINATOR: 'TRANSPORT_COORDINATOR',
  HOSTEL_WARDEN: 'HOSTEL_WARDEN',
  PARENT: 'PARENT',
  STUDENT: 'STUDENT',
} as const;

/**
 * Retired as grants. A parent or student reaches the school through their
 * guardian or student link (the portal), never through a role: these roles
 * hold school-wide `view` on records and finance, which a parent must not
 * have. Holding one grants nothing (RbacService ignores them).
 */
export const PORTAL_ROLE_KEYS: string[] = [ROLE_KEYS.PARENT, ROLE_KEYS.STUDENT];

/** Roles that can never be assigned through the tenant-facing API. */
export const UNASSIGNABLE_ROLE_KEYS: string[] = [ROLE_KEYS.SUPER_ADMIN, ...PORTAL_ROLE_KEYS];

/**
 * The tenant-root role, bound to the school creator on approval.
 * A school must always keep at least one holder: the last one cannot be
 * removed, deactivated, or deleted. Granting/revoking it requires an
 * existing ORGANIZATION_ADMIN of the school (or platform SUPER_ADMIN).
 */
export const TENANT_ROOT_ROLE = ROLE_KEYS.ORGANIZATION_ADMIN;

/**
 * Full-access roles whose permission sets cannot be edited — their power is
 * definitional (platform root / tenant root), not a configurable grant list.
 */
export const PERMISSION_LOCKED_ROLE_KEYS: string[] = [
  ROLE_KEYS.SUPER_ADMIN,
  ROLE_KEYS.ORGANIZATION_ADMIN,
];

/** Roles that cannot be handed out via invitations. */
export const UNINVITABLE_ROLE_KEYS: string[] = [
  ROLE_KEYS.SUPER_ADMIN,
  ROLE_KEYS.ORGANIZATION_ADMIN,
  ...PORTAL_ROLE_KEYS,
];

/**
 * Roles whose grants reach only the classes and subjects the holder teaches
 * (TeachingAssignment, Class.classTeacherId, a department's subjects for an
 * HOD). Seeded onto Role.scope; a school's own roles choose their scope.
 */
export const TEACHING_SCOPE_ROLE_KEYS: string[] = [
  ROLE_KEYS.TEACHER,
  ROLE_KEYS.CLASS_TEACHER,
  ROLE_KEYS.HOD,
];

