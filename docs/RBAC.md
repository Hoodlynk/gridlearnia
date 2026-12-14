# GridLearnia RBAC — Role & Permission Structure

School Management System role-based access control design. Each **tenant is a school**; roles below are scoped to a tenant unless marked platform-level.

> **Status: implemented** (migrations `20260715223646_rbac`, `20261216100000_rbac_scope_and_guardian_invites`). Roles/permissions live in the database, seeded from the matrix in `prisma/seed.ts`; enforcement is the global `PermissionsGuard`, which **denies by default** (§11). Module switches are enforced, row-level teaching scope (§6) is enforced for exams, report cards and attendance, schools can edit system roles and make their own (§10), and every route's access is listed in the generated [ACCESS_MATRIX.md](ACCESS_MATRIX.md).
>
> **Feature flags interact with RBAC**: `TenantModule.moduleKey` matches `Permission.module`, so a permission is only effective while its module is enabled for the tenant (`RbacService.getAccess` drops the rest; a refusal says `reason: "module-off"`). A short core set (`school-settings`, `user-management`) can never be disabled. See ACADEMICS.md §2.

---

## 1. Design Principles

1. **Permissions, not role checks.** Code never asks "is this user a Teacher?" — it asks "can this user `exams:update`?". Roles are just named bundles of permissions. This lets schools customize roles later without code changes.
2. **Permission = `module:action`.** e.g. `attendance:create`, `finance:approve`, `report-cards:export`.
3. **Users can hold multiple roles.** A Teacher is often also a Class Teacher and an HOD. Effective permissions = union of all their roles.
4. **Roles gate modules; scopes gate rows.** RBAC answers "can they touch Attendance at all?" Scope rules answer "which attendance records?" (a Class Teacher sees *their class*, a Parent sees *their children*). Both are enforced server-side.
5. **Tenant isolation is above RBAC.** Every query is already filtered by `tenantId`; RBAC operates inside that boundary. No role except platform Super Admin ever crosses tenants.

---

## 2. Role Catalog

### Layer 0 — Platform (GridLearnia staff, not school users)

| Role | Purpose |
|---|---|
| **SUPER_ADMIN** | Platform operator. Tenant provisioning, billing tiers, suspensions, cross-tenant support. Never appears inside a school's own user list. |

### Layer 1 — School Leadership

| Role | Purpose |
|---|---|
| **ORGANIZATION_ADMIN** | **The tenant root**: full `manage` on every module within the school. Bound to the school creator when a school request is approved (see [ONBOARDING.md](ONBOARDING.md)). Grant/revoke requires an existing ORGANIZATION_ADMIN or platform SUPER_ADMIN; the last holder can never be removed, deactivated, or deleted. |
| **DIRECTOR** (Owner) | School proprietor. Full control of academics + settings, view-only on money movement. A normal assignable role — the root protections live on ORGANIZATION_ADMIN. |
| **PRINCIPAL** | Head of school. Full academic + operational control; view-only on settings and money movement. |
| **DEPUTY_PRINCIPAL** | Academic operations: admissions, student records, communication. View-only elsewhere. |

### Layer 2 — Administrative Staff

| Role | Purpose |
|---|---|
| **BURSAR** | Head of finance: fees, invoicing, procurement approvals. |
| **ACCOUNTANT** | Day-to-day finance entries under the Bursar. Same modules, but `approve` stays Bursar-only. |

### Layer 3 — Academic Staff

| Role | Purpose |
|---|---|
| **HOD** | Head of Department. Teacher permissions + timetable/exams management and department-wide visibility. |
| **TEACHER** | Marks attendance, enters exam scores, assigns homework, views own classes' records. |
| **CLASS_TEACHER** | Additive role on top of Teacher for one class: full student records and report cards for that class. |

### Layer 4 — Support Staff (module specialists)

| Role | Owns module |
|---|---|
| **LIBRARIAN** | Library (catalog, lending) |
| **NURSE** | Medical (health records, incidents) |
| **STOREKEEPER** | Inventory + procurement requests |
| **TRANSPORT_COORDINATOR** | Transport (routes, vehicles, assignments) |
| **HOSTEL_WARDEN** | Hostel (boarding, hostel attendance) |

### Layer 5 — Community (self-service, scope-limited)

| Role | Purpose |
|---|---|
| **PARENT** | Views own children only: records, attendance, report cards, fees, homework. Receives communication. |
| **STUDENT** | Views self only: timetable, homework, report cards, library account. |

### Suggested additions (not in the original matrix — recommend for v2)

| Role | Why |
|---|---|
| **RECEPTIONIST** | Front desk: admissions intake, visitor log, communication — without leadership access. |
| **EXAM_OFFICER** | Schools with exam departments separate exam administration (setting, moderation, publishing) from teaching. |
| **COUNSELOR** | Student welfare notes with a medical-adjacent view; keeps sensitive notes out of general teacher view. |
| **AUDITOR** | Time-boxed read-only + export over Finance for external audits. |

---

## 3. Permission Actions

Reusable actions combined with any module:

| Action | Description |
|---|---|
| `create` | Create records |
| `view` | Read records (scope rules still apply) |
| `update` | Edit records |
| `delete` | Delete/archive records |
| `approve` | Approve workflows (fee waivers, admissions, leave, procurement) |
| `export` | Export to PDF/Excel |
| `print` | Print documents |
| `manage` | Full control incl. module configuration (implies all of the above) |

---

## 4. Modules

`school-settings`, `user-management`, `admissions`, `student-records`, `staff-management`, `attendance`, `timetable`, `exams`, `report-cards`, `homework`, `finance`, `library`, `inventory`, `procurement`, `hostel`, `transport`, `medical`, `communication`, `reports-analytics`

---

## 5. Access Matrix

✅ Full (create/read/update/delete) · 👁️ Read-only or limited · ❌ None

**ORGANIZATION_ADMIN** is not shown as a column: it holds `manage` on every row.

| Module | Super Admin | Director | Principal | Deputy | Bursar | Accountant | HOD | Teacher | Class Teacher | Parent | Student | Librarian | Nurse | Storekeeper | Transport | Hostel |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| School Settings | ✅ | ✅ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| User Management | ✅ | ✅ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Admissions | ✅ | ✅ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Student Records | ✅ | ✅ | ✅ | ✅ | 👁️ | 👁️ | 👁️ | 👁️ | ✅ | 👁️ | 👁️ | ❌ | 👁️ | ❌ | ❌ | 👁️ |
| Staff Management | ✅ | ✅ | 👁️ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Attendance | ✅ | 👁️ | ✅ | 👁️ | ❌ | ❌ | 👁️ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ✅ |
| Timetable | ✅ | ✅ | ✅ | 👁️ | ❌ | ❌ | ✅ | 👁️ | 👁️ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Exams | ✅ | ✅ | ✅ | 👁️ | ❌ | ❌ | ✅ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Report Cards | ✅ | ✅ | ✅ | 👁️ | ❌ | ❌ | ✅ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Homework | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | 👁️ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Finance | ✅ | 👁️ | 👁️ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Library | ✅ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | 👁️ | 👁️ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Inventory | ✅ | 👁️ | ❌ | ❌ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ |
| Procurement | ✅ | 👁️ | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ |
| Hostel | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | 👁️ | 👁️ | ❌ | 👁️ | ❌ | ❌ | ✅ |
| Transport | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ✅ | ❌ |
| Medical | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | 👁️ | 👁️ | ❌ | ✅ | ❌ | ❌ | 👁️ |
| Communication | ✅ | ✅ | ✅ | ✅ | 👁️ | 👁️ | 👁️ | ✅ | ✅ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Reports & Analytics | ✅ | ✅ | ✅ | 👁️ | ✅ | ✅ | 👁️ | 👁️ | 👁️ | ❌ | ❌ | ❌ | ❌ | 👁️ | 👁️ | 👁️ |

**Matrix refinements:**
- ✔ **Finance/procurement `approve` is Bursar-only** (implemented): Accountant's ✅ seeds as full-minus-`approve` — separation of duties: the person entering a payment shouldn't approve it.
- ☐ **Medical details should be Nurse + Counselor only** — teachers seeing full medical history is a privacy risk; give teachers an "allergy/emergency flags" view instead of `medical:view` when the module is built.

**How the matrix becomes data** (`prisma/seed.ts`): ✅ seeds as the single `manage` permission (which implies every action), 👁️ seeds as `view`, and the Accountant exception seeds as `create/view/update/delete/export/print`. Re-running the seed re-syncs system roles to the matrix and purges retired modules/roles — the seed file is the source of truth.

---

## 6. Scope Rules (row-level, applied after RBAC) — *teaching scope implemented*

**Implemented — teaching scope** (`src/rbac/teaching-scope.service.ts`). A role has a `scope`: `SCHOOL` (default) or `TEACHING` (seeded on TEACHER, CLASS_TEACHER, HOD). When a person's grant on `exams`, `report-cards` or `attendance` comes only from TEACHING roles, their **writes** reach only what they teach; reads stay school-wide:

| Write | Allowed for a teaching-scope holder when |
|---|---|
| Assessment create/edit/delete, marks, marks per question | they teach that subject in that class (`TeachingAssignment`), or head a department that covers the subject |
| Assessments from a paper | the above, for every class chosen |
| Class register | they are the class teacher, or teach the class |
| Subject remark on a report card | they teach that subject in the student's class (only changed remarks are checked) |
| Class teacher's remark, CBC ratings | they are the class's class teacher |
| Principal's remark, filling remarks for a level, sending report cards, report card settings, exam series | never: school-wide roles only |

A refusal is a 403 with `code: "OUTSIDE_TEACHING_SCOPE"`.

**Implemented — parents and students.** The PARENT and STUDENT roles are retired as grants (`PORTAL_ROLE_KEYS`): they held school-wide `view` on records and finance. A guardian reaches the school through their guardian record (`Guardian.userId`, set by a guardian invitation) and the parent portal (`/portal/*`, `@ForPersona('guardian')`), which reads only their linked children. Portal accounts hold no role and do not count against the school's user limit.

| Role | Scope filter |
|---|---|
| Teacher | Own assigned classes/subjects (via `teacher_assignments`) |
| Class Teacher | Full access only for their assigned class |
| HOD | Own department's teachers/subjects |
| Parent | Only students linked via `guardian_links` |
| Student | Only `self` |
| Hostel Warden | Only assigned hostel(s) |
| Everyone | Only own tenant (enforced globally, before any of the above) |

A ✅ in the matrix means "full CRUD **within scope**" — a Class Teacher's ✅ on Student Records is their class, not the school.

---

## 7. Data Model — *implemented*

See `prisma/schema.prisma` (RBAC section) — the old `role` enum on users is gone, replaced by:

- **`roles`** — `tenantId NULL` = seeded system role shared by all schools; `tenantId` set = tenant-owned custom/cloned role. `@@unique([tenantId, key])` plus a **partial unique index** (`roles_system_key_unique ON (key) WHERE tenantId IS NULL`, added in raw migration SQL) — needed because Postgres treats NULLs as distinct, so the composite unique alone would allow duplicate system roles.
- **`permissions`** — the platform catalog, one row per `module` × `action`, unique on the pair.
- **`role_permissions`** — role ↔ permission join, cascade-deleted from either side.
- **`user_roles`** — user ↔ role join (**multi-role**), with optional `classId`/`departmentId` scope anchors reserved for §6.

Supporting scope tables (future, with the academic schema): `teacher_assignments` (teacher ↔ class/subject), `guardian_links` (parent ↔ student).

---

## 8. Enforcement in NestJS — *implemented*

Global guard chain: `IpRateLimitGuard → JwtAuthGuard → EmailVerifiedGuard → TenantGuard → SuperAdminGuard → PermissionsGuard` (registered in `app.module.ts`; see ARCHITECTURE.md §3).

```ts
// controller (src/rbac/decorators/require-permissions.decorator.ts)
@RequirePermissions('exams:update')
@Patch('exams/:id')
updateExam(...) {}
```

- **`PermissionsGuard`** (`src/rbac/guards/permissions.guard.ts`): reads `@RequirePermissions()` metadata (all listed permissions required), resolves the user's roles → flattened permission set via `RbacService`, and checks each. `module:manage` satisfies any action on that module. Routes without the decorator only require authentication; `@Public()` routes skip auth entirely.
- **`RbacService`** (`src/rbac/rbac.service.ts`): resolution is cached in-process for **60s per user** and invalidated immediately on role assign/remove. *TODO: move the cache to Redis when scaling past one instance so revocation propagates across dynos within the TTL.*
- **JWT stays slim**: the token carries `sub` + `tenantId` + `email` only — no roles or permissions — so role changes take effect on the next request, not at token expiry. `GET /auth/me` returns the resolved `roles` and `permissions` arrays for the frontend to drive menus/buttons.
- **Registration & onboarding**: `POST /auth/register` creates a platform-level user (no school, zero roles ⇒ zero access). Schools and role grants come from the onboarding flow — see [ONBOARDING.md](ONBOARDING.md).
- **Scope enforcement lives in services** (with §6): every service method adds the resolved scope (e.g. allowed `classIds`) to the Prisma `where` — same pattern as `tenantId` today.
- ✔ **Audit** (implemented): `AuditService` writes role grants/revokes, school review outcomes, campus + module changes, invitation acceptance, and super-admin creation to `audit_logs`, and fires an alert webhook on critical events. Coverage of finance/records `approve`/`delete`/`export` follows when those modules are built.

## 9. Role Administration API & Guard Rails — *implemented*

| Endpoint | Permission required |
|---|---|
| `GET /api/v1/roles` — roles visible to the school, with permissions + assignment counts | `user-management:view` |
| `GET /api/v1/roles/permissions` — platform catalog grouped by module | `user-management:view` |
| `POST /api/v1/users/:id/roles` `{ roleKey }` — assign (additive, multi-role) | `user-management:manage` |
| `DELETE /api/v1/users/:id/roles/:roleKey` — revoke | `user-management:manage` |

Guard rails, strictest first:

| Role | Rule |
|---|---|
| SUPER_ADMIN | Never assignable through the tenant API; hidden from `GET /roles`. Bootstrapped via seed (`SEED_SUPERADMIN_EMAIL/PASSWORD`). |
| ORGANIZATION_ADMIN | The tenant root. Grant **and** revoke require an existing ORGANIZATION_ADMIN or SUPER_ADMIN (checked uncached, so a just-revoked admin can't ride the permission cache). The **last** org admin of a school cannot be removed, deactivated, or deleted. Never grantable via invitation. |
| everything else | Anyone with `user-management:manage`; also grantable via invitations. |

Seeding: `npm run prisma:seed` — idempotent; in production it seeds only roles/permissions (no demo school). Run once per environment after migrations.

## 10. Per-Tenant Customization (clone-on-write) — *pattern implemented for academics; roles pending*

The same clone-on-write pattern is **already shipped for curricula & grading
schemes** (adopt a system template → tenant-owned editable copy; see
[ACADEMICS.md](ACADEMICS.md) §3). For **roles**, the schema supports it
(`Role.tenantId` + the shadowing lookup in `RbacService.resolveRole`) but the
clone/edit API is not built yet. Schools will be able to adjust roles **and their permissions** without affecting other tenants:

- **System roles** (`tenantId = null`) are the seeded defaults shared by all schools. They are never edited in place.
- **Editing a role clones it**: the first time a school modifies e.g. TEACHER, the role row + its `role_permissions` are copied with their `tenantId`. Edits apply to the clone only.
- **Resolution order**: a tenant-owned role with a given `key` shadows the system role with the same `key` (enforced by `@@unique([tenantId, key])`).
- **Custom roles**: schools can create new roles (e.g. "Chaplain") by assembling permissions from the platform catalog.

Fixed platform-wide, never tenant-editable:
1. The **permission catalog** (`module:action` pairs) — each permission maps to enforced code paths.
2. **Tenant isolation** — no custom role crosses `tenantId`.
3. **Grant ceiling** — a custom role may only include permissions that at least one seeded staff role holds, preventing e.g. `finance:view` being granted beyond its intended audience by accident.

(An allow/deny override table was considered instead of cloning; rejected because resolved permissions become non-literal — harder to audit and display. With clones, a role's `role_permissions` rows are exactly what it can do.)

## 11. Hardening (v2) — *implemented*

Modelled on the tracking-backend RBAC v2 plan.

**Deny by default.** Every route declares who may call it: `@RequirePermissions(...)`, `@RequireSuperAdmin()`, `@Public()`, `@SignedIn()` (any signed-in account: profile, sessions, applying for a school), `@AnyMember()` (any member of the school) or `@ForPersona('staff' | 'guardian' | 'student')`. An undeclared route is refused (`ROUTE_UNDECLARED`), `src/rbac/route-audit.spec.ts` fails the build, and the server logs it at start-up. The same test keeps [ACCESS_MATRIX.md](ACCESS_MATRIX.md) current (`npm run access-matrix`).

**One decision point.** `RbacService.decide(access, required)` → `{ allowed, reason, missing }`. Refusals are 403s with a code the app acts on:

| code | reason | meaning |
|---|---|---|
| `PERMISSION_REQUIRED` | `role` | no role of theirs grants it |
| `MODULE_OFF` | `module-off` | they have it, but the module is switched off for the school |
| `PERSONA_REQUIRED` | `persona` | the route is for guardians/students/staff and they aren't one |
| `OUTSIDE_TEACHING_SCOPE` | `scope` | not a class or subject they teach (§6) |
| `ROUTE_UNDECLARED` | `undeclared` | the route declares no access (a bug) |
| `BEYOND_YOUR_ACCESS`, `SELF_ROLE_CHANGE`, `LAST_ADMIN`, `ROLE_NOT_ASSIGNABLE`, `ROLE_LOCKED` | | escalation rules, below |
| `STEP_UP_REQUIRED`, `STEP_UP_FAILED` | | send your password again |

**Permission catalogue in code** (`src/rbac/permission-catalogue.ts`, served at `GET /roles/permissions`): a label, group and description per module, a label per action, which permissions are **sensitive** (money, access, many people's personal data, speaking to parents), and what each needs (every action needs `view`; custom roles get it added).

**Escalation rules** (role grants, removals, invitations, role edits):
1. Nobody changes their own roles, or edits a role they hold.
2. Ceiling: you can only give, take away or edit permissions you hold yourself. A Director with `user-management:manage` and `finance:view` cannot make someone a Bursar.
3. Platform ceiling: a school role can only hold permissions some seeded staff role holds.
4. Step-up: granting or inviting into a role with a sensitive permission, or adding one to a role, asks for the actor's password (good for 5 minutes).
5. The last ORGANIZATION_ADMIN stays protected; only an ORGANIZATION_ADMIN hands it out.
6. Every change is audited with the permissions added and removed and the role's version.

**Personas and dashboards.** `GET /auth/me` returns `personas` (`staff`, `guardian`, `student`), `dashboards` (staff homes this person may open, default first: `leadership`, `finance`, `teacher`, `general`), `offModules` and `teachingOnly`. Data: `GET /dashboards/teacher`, `GET /dashboards/finance`, `GET /portal/children`.

**Explain and review.** `GET /roles/explain?userId&permission` says whether someone can do something, through which roles, whether the module is on, and their reach (school or teaching). `GET /roles/access-review` lists everyone with a role and their sensitive access, with a 90-day review reminder; `.../export` is the CSV; `POST .../complete` records the review.
