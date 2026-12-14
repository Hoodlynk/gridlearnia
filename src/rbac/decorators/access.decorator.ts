import { SetMetadata } from '@nestjs/common';

export const ACCESS_KEY = 'accessPolicy';

export type Persona = 'staff' | 'guardian' | 'student';

/**
 * How a route that needs no `module:action` permission declares who may call
 * it. Every signed-in route must carry one of: @RequirePermissions(),
 * @RequireSuperAdmin(), @Public(), or one of these. A route with none is
 * refused (deny by default), and the route audit test fails the build.
 */
export type AccessPolicy =
  { kind: 'signed-in' } | { kind: 'member' } | { kind: 'persona'; personas: Persona[] };

/**
 * Any signed-in account, in a school or not: their own profile, sessions,
 * switching school, and applying to open a school.
 */
export const SignedIn = () => SetMetadata(ACCESS_KEY, { kind: 'signed-in' } as AccessPolicy);

/** Any active member of the school the request acts in, whatever their roles. */
export const AnyMember = () => SetMetadata(ACCESS_KEY, { kind: 'member' } as AccessPolicy);

/**
 * Members who are one of these personas in the school: `guardian` = linked to a
 * student as their guardian, `student` = the student's own login, `staff` =
 * holds a staff role. The service still limits rows to the caller's own
 * children or self.
 */
export const ForPersona = (...personas: Persona[]) =>
  SetMetadata(ACCESS_KEY, { kind: 'persona', personas } as AccessPolicy);
