# Access matrix

Generated from the route decorators by `npm run access-matrix`; do not edit by hand.
The route audit test fails when this file is out of date or a route declares no access.

326 routes: 5 member, 260 permission, 11 persona, 16 public, 11 signed-in, 23 super-admin.


## /academics

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/academics/catalog/curricula` | `school-settings:view` | yes |
| GET | `/academics/catalog/grading-schemes` | `school-settings:view` | yes |
| GET | `/academics/classes` | `school-settings:view` | yes |
| POST | `/academics/classes` | `school-settings:create` | yes |
| DELETE | `/academics/classes/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/classes/:id` | `school-settings:update` | yes |
| POST | `/academics/curricula` | `school-settings:create` | yes |
| DELETE | `/academics/curricula/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/curricula/:id` | `school-settings:update` | yes |
| POST | `/academics/curricula/:id/subjects` | `school-settings:update` | yes |
| DELETE | `/academics/curricula/:id/subjects/:subjectId` | `school-settings:update` | yes |
| PATCH | `/academics/curricula/:id/subjects/:subjectId` | `school-settings:update` | yes |
| POST | `/academics/curricula/clone` | `school-settings:create` | yes |
| GET | `/academics/grades` | `school-settings:view` | yes |
| POST | `/academics/grades` | `school-settings:create` | yes |
| DELETE | `/academics/grades/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/grades/:id` | `school-settings:update` | yes |
| POST | `/academics/grading-schemes` | `school-settings:create` | yes |
| DELETE | `/academics/grading-schemes/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/grading-schemes/:id` | `school-settings:update` | yes |
| PUT | `/academics/grading-schemes/:id/bands` | `school-settings:update` | yes |
| POST | `/academics/grading-schemes/clone` | `school-settings:create` | yes |
| GET | `/academics/sections` | `school-settings:view` | yes |
| POST | `/academics/sections` | `school-settings:create` | yes |
| DELETE | `/academics/sections/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/sections/:id` | `school-settings:update` | yes |
| GET | `/academics/years` | `school-settings:view` | yes |
| POST | `/academics/years` | `school-settings:create` | yes |
| DELETE | `/academics/years/:id` | `school-settings:delete` | yes |
| PATCH | `/academics/years/:id` | `school-settings:update` | yes |
| POST | `/academics/years/:id/set-current` | `school-settings:update` | yes |
| PUT | `/academics/years/:id/terms` | `school-settings:update` | yes |

## /assessment

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/assessment/assessments` | `exams:view` | yes |
| POST | `/assessment/assessments` | `exams:create` | yes |
| DELETE | `/assessment/assessments/:id` | `exams:delete` | yes |
| PATCH | `/assessment/assessments/:id` | `exams:update` | yes |
| GET | `/assessment/assessments/:id/scores` | `exams:view` | yes |
| PUT | `/assessment/assessments/:id/scores` | `exams:update` | yes |
| GET | `/assessment/report-card/:enrollmentId` | `report-cards:view` | yes |

## /attendance

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/attendance` | `attendance:view` | yes |
| PUT | `/attendance` | `attendance:update` | yes |
| GET | `/attendance/summary` | `attendance:view` | yes |

## /auth

| Method | Path | Who | School |
|---|---|---|---|
| POST | `/auth/2fa/resend` | public |  |
| POST | `/auth/2fa/verify` | public |  |
| POST | `/auth/admin/login` | public |  |
| POST | `/auth/forgot-password` | public |  |
| POST | `/auth/login` | public |  |
| POST | `/auth/logout` | public |  |
| POST | `/auth/logout-all` | any signed-in account |  |
| GET | `/auth/me` | any signed-in account |  |
| POST | `/auth/refresh` | public |  |
| POST | `/auth/register` | public |  |
| POST | `/auth/resend-verification` | any signed-in account |  |
| POST | `/auth/reset-password` | public |  |
| POST | `/auth/student/login` | public |  |
| POST | `/auth/switch-school` | any signed-in account |  |
| POST | `/auth/verify-email` | public |  |

## /ballots

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/ballots` | any member of the school | yes |
| GET | `/ballots/:id` | any member of the school | yes |
| POST | `/ballots/:id` | any member of the school | yes |
| POST | `/ballots/:id/verify` | any member of the school | yes |

## /campuses

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/campuses` | `school-settings:view` | yes |

## /dashboards

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/dashboards/finance` | `finance:view` | yes |
| GET | `/dashboards/teacher` | persona: staff | yes |

## /exams

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/exams/assessments/:id/answer-sheets/layout` | `exams:update` | yes |
| GET | `/exams/assessments/:id/answer-sheets/pdf` | `exams:view` | yes |
| POST | `/exams/assessments/:id/answer-sheets/scan` | `exams:update` | yes |
| GET | `/exams/assessments/:id/question-scores` | `exams:view` | yes |
| PUT | `/exams/assessments/:id/question-scores` | `exams:update` | yes |
| GET | `/exams/comment-bank` | `report-cards:view` | yes |
| POST | `/exams/comment-bank` | `report-cards:update` | yes |
| DELETE | `/exams/comment-bank/:entryId` | `report-cards:update` | yes |
| PATCH | `/exams/comment-bank/:entryId` | `report-cards:update` | yes |
| POST | `/exams/comment-bank/suggested` | `report-cards:update` | yes |
| POST | `/exams/images` | `exams:create` | yes |
| GET | `/exams/images/urls` | `exams:view` | yes |
| GET | `/exams/online-tests` | `exams:view` | yes |
| POST | `/exams/online-tests` | `exams:create` | yes |
| DELETE | `/exams/online-tests/:id` | `exams:delete` | yes |
| GET | `/exams/online-tests/:id` | `exams:view` | yes |
| PATCH | `/exams/online-tests/:id` | `exams:update` | yes |
| GET | `/exams/online-tests/:id/attempts/:attemptId` | `exams:view` | yes |
| POST | `/exams/online-tests/:id/attempts/:attemptId/extend` | `exams:update` | yes |
| PUT | `/exams/online-tests/:id/attempts/:attemptId/marks` | `exams:update` | yes |
| DELETE | `/exams/online-tests/:id/release` | `exams:update` | yes |
| POST | `/exams/online-tests/:id/release` | `exams:update` | yes |
| GET | `/exams/papers` | `exams:view` | yes |
| POST | `/exams/papers` | `exams:create` | yes |
| DELETE | `/exams/papers/:id` | `exams:delete` | yes |
| GET | `/exams/papers/:id` | `exams:view` | yes |
| PATCH | `/exams/papers/:id` | `exams:update` | yes |
| GET | `/exams/papers/:id/analysis` | `exams:view` | yes |
| POST | `/exams/papers/:id/assessments` | `exams:create` | yes |
| POST | `/exams/papers/:id/duplicate` | `exams:create` | yes |
| POST | `/exams/papers/:id/generate` | `exams:update` | yes |
| PUT | `/exams/papers/:id/items` | `exams:update` | yes |
| GET | `/exams/papers/:id/pdf` | `exams:view` | yes |
| GET | `/exams/questions` | `exams:view` | yes |
| POST | `/exams/questions` | `exams:create` | yes |
| DELETE | `/exams/questions/:id` | `exams:delete` | yes |
| GET | `/exams/questions/:id` | `exams:view` | yes |
| PATCH | `/exams/questions/:id` | `exams:update` | yes |
| POST | `/exams/questions/:id/duplicate` | `exams:create` | yes |
| GET | `/exams/questions/summary` | `exams:view` | yes |
| GET | `/exams/questions/topics` | `exams:view` | yes |
| GET | `/exams/report-cards/settings` | `report-cards:view` | yes |
| PATCH | `/exams/report-cards/settings` | `report-cards:update` | yes |
| GET | `/exams/series` | `exams:view` | yes |
| POST | `/exams/series` | `exams:create` | yes |
| DELETE | `/exams/series/:id` | `exams:delete` | yes |
| PATCH | `/exams/series/:id` | `exams:update` | yes |
| PUT | `/exams/series/:id/assessments` | `exams:update` | yes |
| GET | `/exams/series/:id/report-cards` | `report-cards:view` | yes |
| POST | `/exams/series/:id/report-cards/fill-remarks` | `report-cards:update` | yes |
| GET | `/exams/series/:id/report-cards/pdf` | `report-cards:print` | yes |
| PUT | `/exams/series/:id/report-cards/remarks` | `report-cards:update` | yes |
| POST | `/exams/series/:id/report-cards/send` | `report-cards:approve` | yes |
| GET | `/exams/series/:id/results` | `exams:view` | yes |
| GET | `/exams/series/:id/results/export` | `exams:view` | yes |

## /finance

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/finance/accounts` | `finance:view` | yes |
| GET | `/finance/accounts/:studentId` | `finance:view` | yes |
| GET | `/finance/accounts/export` | `finance:export` | yes |
| GET | `/finance/fee-structures` | `finance:view` | yes |
| POST | `/finance/fee-structures` | `finance:create` | yes |
| DELETE | `/finance/fee-structures/:id` | `finance:delete` | yes |
| GET | `/finance/fee-structures/:id` | `finance:view` | yes |
| PATCH | `/finance/fee-structures/:id` | `finance:update` | yes |
| GET | `/finance/invoices` | `finance:view` | yes |
| POST | `/finance/invoices` | `finance:create` | yes |
| DELETE | `/finance/invoices/:id` | `finance:delete` | yes |
| GET | `/finance/invoices/:id` | `finance:view` | yes |
| PATCH | `/finance/invoices/:id` | `finance:update` | yes |
| PATCH | `/finance/invoices/:id/status` | `finance:approve` | yes |
| GET | `/finance/invoices/export` | `finance:export` | yes |
| POST | `/finance/invoices/generate` | `finance:create` | yes |
| GET | `/finance/payments` | `finance:view` | yes |
| POST | `/finance/payments` | `finance:create` | yes |
| DELETE | `/finance/payments/:id` | `finance:delete` | yes |
| GET | `/finance/payments/:id` | `finance:view` | yes |
| PATCH | `/finance/payments/:id` | `finance:update` | yes |
| POST | `/finance/payments/:id/allocations` | `finance:update` | yes |

## /health

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/health` | public |  |

## /invitations

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/invitations` | `user-management:view` | yes |
| POST | `/invitations` | `user-management:manage` | yes |
| DELETE | `/invitations/:id` | `user-management:manage` | yes |
| POST | `/invitations/accept` | any signed-in account |  |
| POST | `/invitations/guardians/:guardianId` | `student-records:update` | yes |

## /learn

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/learn/me` | persona: student | yes |
| GET | `/learn/tests` | persona: student | yes |
| PUT | `/learn/tests/:id/answers` | persona: student | yes |
| GET | `/learn/tests/:id/paper` | persona: student | yes |
| GET | `/learn/tests/:id/result` | persona: student | yes |
| POST | `/learn/tests/:id/start` | persona: student | yes |
| POST | `/learn/tests/:id/submit` | persona: student | yes |

## /migration

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/migration/imports` | `school-settings:view` | yes |
| POST | `/migration/imports` | `school-settings:manage` | yes |
| GET | `/migration/imports/:id` | `school-settings:view` | yes |
| POST | `/migration/imports/:id/cancel` | `school-settings:manage` | yes |
| POST | `/migration/imports/:id/commit` | `school-settings:manage` | yes |
| POST | `/migration/imports/:id/file` | `school-settings:manage` | yes |
| GET | `/migration/imports/:id/rows` | `school-settings:view` | yes |
| POST | `/migration/imports/:id/validate` | `school-settings:manage` | yes |
| GET | `/migration/imports/catalog` | `school-settings:view` | yes |
| GET | `/migration/imports/templates/:entity` | `school-settings:view` | yes |

## /news

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/news` | any member of the school | yes |

## /platform

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/platform/roles` | platform admin |  |
| PATCH | `/platform/roles/:key` | platform admin |  |
| GET | `/platform/roles/permissions` | platform admin |  |
| GET | `/platform/school-requests` | platform admin |  |
| POST | `/platform/school-requests/:id/approve` | platform admin |  |
| GET | `/platform/school-requests/:id/documents/:documentId/download` | platform admin |  |
| POST | `/platform/school-requests/:id/reject` | platform admin |  |
| POST | `/platform/school-requests/:id/request-changes` | platform admin |  |
| GET | `/platform/school-requests/stats` | platform admin |  |
| GET | `/platform/tenants` | platform admin |  |
| DELETE | `/platform/tenants/:id` | platform admin |  |
| PATCH | `/platform/tenants/:id` | platform admin |  |
| POST | `/platform/tenants/:id/export` | platform admin |  |
| POST | `/platform/tenants/:id/purge` | platform admin |  |
| POST | `/platform/tenants/:id/undelete` | platform admin |  |
| GET | `/platform/tenants/:id/usage` | platform admin |  |
| GET | `/platform/tenants/:tenantId/campuses` | platform admin |  |
| POST | `/platform/tenants/:tenantId/campuses` | platform admin |  |
| DELETE | `/platform/tenants/:tenantId/campuses/:campusId` | platform admin |  |
| PATCH | `/platform/tenants/:tenantId/campuses/:campusId` | platform admin |  |
| GET | `/platform/tenants/:tenantId/modules` | platform admin |  |
| PATCH | `/platform/tenants/:tenantId/modules/:moduleKey` | platform admin |  |
| POST | `/platform/tenants/restore` | platform admin |  |

## /portal

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/portal/children` | persona: guardian | yes |
| GET | `/portal/children/:studentId` | persona: guardian | yes |
| GET | `/portal/children/:studentId/report-cards/:seriesId/pdf` | persona: guardian | yes |

## /public

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/public/schools/:subdomain` | public |  |
| GET | `/public/schools/:subdomain/assets/:asset` | public |  |
| POST | `/public/schools/:subdomain/enquiries` | public |  |
| GET | `/public/schools/:subdomain/images/:id` | public |  |

## /roles

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/roles` | `user-management:view` | yes |
| POST | `/roles` | `user-management:manage` | yes |
| PATCH | `/roles/:key` | `user-management:manage` | yes |
| DELETE | `/roles/:key/archive` | `user-management:manage` | yes |
| POST | `/roles/:key/archive` | `user-management:manage` | yes |
| POST | `/roles/:key/reset` | `user-management:manage` | yes |
| GET | `/roles/access-review` | `user-management:view` | yes |
| POST | `/roles/access-review/complete` | `user-management:manage` | yes |
| GET | `/roles/access-review/export` | `user-management:export` | yes |
| GET | `/roles/explain` | `user-management:view` | yes |
| GET | `/roles/permissions` | `user-management:view` | yes |

## /school-requests

| Method | Path | Who | School |
|---|---|---|---|
| POST | `/school-requests` | any signed-in account |  |
| GET | `/school-requests/availability` | any signed-in account |  |
| PUT | `/school-requests/draft` | any signed-in account |  |
| POST | `/school-requests/draft/submit` | any signed-in account |  |
| GET | `/school-requests/mine` | any signed-in account |  |
| POST | `/school-requests/uploads` | any signed-in account |  |

## /sis

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/sis/admission-numbers` | `student-records:view` | yes |
| GET | `/sis/admission-numbers/settings` | `school-settings:view` | yes |
| PATCH | `/sis/admission-numbers/settings` | `school-settings:update` | yes |
| POST | `/sis/classes/:classId/student-logins` | `student-records:update` | yes |
| GET | `/sis/enrollments` | `admissions:view` | yes |
| POST | `/sis/enrollments` | `admissions:create` | yes |
| DELETE | `/sis/enrollments/:id` | `admissions:delete` | yes |
| PATCH | `/sis/enrollments/:id` | `admissions:update` | yes |
| GET | `/sis/guardians` | `student-records:view` | yes |
| POST | `/sis/guardians` | `student-records:create` | yes |
| DELETE | `/sis/guardians/:id` | `student-records:delete` | yes |
| PATCH | `/sis/guardians/:id` | `student-records:update` | yes |
| GET | `/sis/students` | `student-records:view` | yes |
| POST | `/sis/students` | `student-records:create` | yes |
| DELETE | `/sis/students/:id` | `student-records:delete` | yes |
| GET | `/sis/students/:id` | `student-records:view` | yes |
| PATCH | `/sis/students/:id` | `student-records:update` | yes |
| POST | `/sis/students/:id/guardians` | `student-records:update` | yes |
| DELETE | `/sis/students/:id/guardians/:guardianId` | `student-records:update` | yes |
| POST | `/sis/students/:id/guardians/new` | `student-records:update` | yes |
| DELETE | `/sis/students/:id/login` | `student-records:update` | yes |
| POST | `/sis/students/:id/login` | `student-records:update` | yes |
| GET | `/sis/students/export` | `student-records:export` | yes |

## /staff

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/staff/departments` | `staff-management:view` | yes |
| POST | `/staff/departments` | `staff-management:create` | yes |
| DELETE | `/staff/departments/:id` | `staff-management:delete` | yes |
| PATCH | `/staff/departments/:id` | `staff-management:update` | yes |
| POST | `/staff/departments/:id/subjects` | `staff-management:update` | yes |
| DELETE | `/staff/departments/:id/subjects/:subjectId` | `staff-management:update` | yes |
| GET | `/staff/members` | `staff-management:view` | yes |
| POST | `/staff/members` | `staff-management:create` | yes |
| DELETE | `/staff/members/:id` | `staff-management:delete` | yes |
| GET | `/staff/members/:id` | `staff-management:view` | yes |
| PATCH | `/staff/members/:id` | `staff-management:update` | yes |
| POST | `/staff/members/:id/invite` | `staff-management:update` + `user-management:manage` | yes |
| PUT | `/staff/members/:id/user` | `staff-management:update` + `user-management:manage` | yes |
| GET | `/staff/members/export` | `staff-management:export` | yes |
| GET | `/staff/teaching-assignments` | `staff-management:view` | yes |
| POST | `/staff/teaching-assignments` | `staff-management:create` | yes |
| DELETE | `/staff/teaching-assignments/:id` | `staff-management:delete` | yes |
| PUT | `/staff/teaching-assignments/class-teacher` | `staff-management:update` | yes |

## /tenants

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/tenants/me` | `school-settings:view` | yes |
| PATCH | `/tenants/me` | `school-settings:update` | yes |
| DELETE | `/tenants/me/logo` | `school-settings:update` | yes |
| GET | `/tenants/me/logo` | `school-settings:view` | yes |
| POST | `/tenants/me/logo` | `school-settings:update` | yes |
| GET | `/tenants/me/site` | `school-settings:view` | yes |
| PATCH | `/tenants/me/site` | `school-settings:update` | yes |
| POST | `/tenants/me/site/discard` | `school-settings:update` | yes |
| PUT | `/tenants/me/site/draft` | `school-settings:update` | yes |
| GET | `/tenants/me/site/enquiries` | `school-settings:view` | yes |
| DELETE | `/tenants/me/site/enquiries/:id` | `school-settings:update` | yes |
| PATCH | `/tenants/me/site/enquiries/:id` | `school-settings:update` | yes |
| DELETE | `/tenants/me/site/hero` | `school-settings:update` | yes |
| POST | `/tenants/me/site/hero` | `school-settings:update` | yes |
| GET | `/tenants/me/site/images` | `school-settings:view` | yes |
| POST | `/tenants/me/site/images` | `school-settings:update` | yes |
| DELETE | `/tenants/me/site/images/:id` | `school-settings:update` | yes |
| GET | `/tenants/me/site/images/:id/url` | `school-settings:view` | yes |
| POST | `/tenants/me/site/publish` | `school-settings:update` | yes |

## /timetable

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/timetable/entries/:entryId/legal-moves` | `timetable:view` | yes |
| POST | `/timetable/entries/:entryId/move` | `timetable:update` | yes |
| POST | `/timetable/entries/:entryId/swap` | `timetable:update` | yes |
| GET | `/timetable/periods` | `timetable:view` | yes |
| PUT | `/timetable/periods` | `timetable:update` | yes |
| POST | `/timetable/periods/generate` | `timetable:update` | yes |
| GET | `/timetable/readiness` | `timetable:view` | yes |
| GET | `/timetable/requirements` | `timetable:view` | yes |
| PATCH | `/timetable/requirements/:id` | `timetable:update` | yes |
| GET | `/timetable/rooms` | `timetable:view` | yes |
| POST | `/timetable/rooms` | `timetable:create` | yes |
| DELETE | `/timetable/rooms/:id` | `timetable:delete` | yes |
| PATCH | `/timetable/rooms/:id` | `timetable:update` | yes |
| GET | `/timetable/runs/:runId` | `timetable:view` | yes |
| GET | `/timetable/settings` | `timetable:view` | yes |
| PATCH | `/timetable/settings` | `timetable:update` | yes |
| GET | `/timetable/swap-requests` | `timetable:view` | yes |
| POST | `/timetable/swap-requests` | `timetable:view` | yes |
| POST | `/timetable/swap-requests/:id/approve` | `timetable:update` | yes |
| POST | `/timetable/swap-requests/:id/cancel` | `timetable:view` | yes |
| POST | `/timetable/swap-requests/:id/reject` | `timetable:update` | yes |
| GET | `/timetable/timetables` | `timetable:view` | yes |
| POST | `/timetable/timetables` | `timetable:create` | yes |
| DELETE | `/timetable/timetables/:id` | `timetable:delete` | yes |
| PATCH | `/timetable/timetables/:id` | `timetable:update` | yes |
| POST | `/timetable/timetables/:id/archive` | `timetable:update` | yes |
| GET | `/timetable/timetables/:id/entries` | `timetable:view` | yes |
| POST | `/timetable/timetables/:id/generate` | `timetable:update` | yes |
| POST | `/timetable/timetables/:id/publish` | `timetable:update` | yes |
| GET | `/timetable/timetables/:id/run` | `timetable:view` | yes |
| GET | `/timetable/timetables/active` | `timetable:view` | yes |
| GET | `/timetable/unavailability/:staffId` | `timetable:view` | yes |
| PUT | `/timetable/unavailability/:staffId` | `timetable:update` | yes |

## /users

| Method | Path | Who | School |
|---|---|---|---|
| GET | `/users` | `user-management:view` | yes |
| DELETE | `/users/:id` | `user-management:delete` | yes |
| GET | `/users/:id` | `user-management:view` | yes |
| PATCH | `/users/:id` | `user-management:update` | yes |
| POST | `/users/:id/roles` | `user-management:manage` | yes |
| DELETE | `/users/:id/roles/:roleKey` | `user-management:manage` | yes |

## /voting

| Method | Path | Who | School |
|---|---|---|---|
| POST | `/voting/electorate/preview` | `voting:create` | yes |
| GET | `/voting/groups` | `voting:view` | yes |
| POST | `/voting/groups` | `voting:manage` | yes |
| DELETE | `/voting/groups/:id` | `voting:manage` | yes |
| PATCH | `/voting/groups/:id` | `voting:manage` | yes |
| PUT | `/voting/groups/:id/members` | `voting:manage` | yes |
| GET | `/voting/people` | `voting:manage` | yes |
| GET | `/voting/votes` | `voting:view` | yes |
| POST | `/voting/votes` | `voting:create` | yes |
| DELETE | `/voting/votes/:id` | `voting:create` | yes |
| GET | `/voting/votes/:id` | `voting:view` | yes |
| PATCH | `/voting/votes/:id` | `voting:create` | yes |
| POST | `/voting/votes/:id/close` | `voting:create` | yes |
| POST | `/voting/votes/:id/publish` | `voting:create` | yes |
| POST | `/voting/votes/:id/publish-results` | `voting:create` | yes |
