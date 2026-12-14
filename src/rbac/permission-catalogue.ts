import { ACTIONS, Action, MODULES, Module } from './rbac.constants';

/**
 * The permission catalogue: every `module:action` the code can check, with the
 * words a school administrator sees in the roles editor. Actions live in code;
 * roles (bundles of these) live in data. A permission that is not in this
 * catalogue cannot be granted, and a route cannot require one.
 */

export type ModuleGroup = 'School' | 'People' | 'Teaching' | 'Office' | 'Services';

interface ModuleInfo {
  label: string;
  group: ModuleGroup;
  description: string;
}

export const MODULE_INFO: Record<Module, ModuleInfo> = {
  'school-settings': {
    label: 'School settings',
    group: 'School',
    description: 'School profile, terms, campuses, website and modules',
  },
  'user-management': {
    label: 'Users and roles',
    group: 'School',
    description: 'Who can sign in and what each person can do',
  },
  admissions: {
    label: 'Admissions',
    group: 'People',
    description: 'Applications and admitting new students',
  },
  'student-records': {
    label: 'Student records',
    group: 'People',
    description: 'Student profiles, guardians, enrolment and transfers',
  },
  'staff-management': {
    label: 'Staff',
    group: 'People',
    description: 'Staff profiles, departments and teaching assignments',
  },
  attendance: {
    label: 'Attendance',
    group: 'Teaching',
    description: 'Daily class registers',
  },
  timetable: {
    label: 'Timetable',
    group: 'Teaching',
    description: 'Periods, rooms and the school timetable',
  },
  exams: {
    label: 'Exams',
    group: 'Teaching',
    description: 'Question bank, papers, assessments, marks and results',
  },
  'report-cards': {
    label: 'Report cards',
    group: 'Teaching',
    description: 'Remarks, printing and sending report cards to parents',
  },
  homework: { label: 'Homework', group: 'Teaching', description: 'Assignments and submissions' },
  finance: {
    label: 'Finance',
    group: 'Office',
    description: 'Fees, invoices, payments and balances',
  },
  library: { label: 'Library', group: 'Services', description: 'Catalogue and lending' },
  inventory: { label: 'Inventory', group: 'Office', description: 'Stores and stock' },
  procurement: {
    label: 'Procurement',
    group: 'Office',
    description: 'Purchase requests and orders',
  },
  hostel: { label: 'Hostel', group: 'Services', description: 'Boarding and dormitories' },
  transport: { label: 'Transport', group: 'Services', description: 'Routes, vehicles and riders' },
  medical: { label: 'Medical', group: 'Services', description: 'Sick bay visits and health notes' },
  communication: {
    label: 'Communication',
    group: 'Office',
    description: 'Messages to parents and staff',
  },
  'reports-analytics': {
    label: 'Reports and analytics',
    group: 'School',
    description: 'School-wide reports and exports',
  },
  voting: {
    label: 'Voting',
    group: 'School',
    description: 'Elections, polls and board votes; Add lets staff hold their own polls',
  },
};

export const ACTION_LABELS: Record<Action, string> = {
  view: 'View',
  create: 'Add',
  update: 'Edit',
  delete: 'Delete',
  approve: 'Approve',
  export: 'Export',
  print: 'Print',
  manage: 'Full control',
};

/** Display order in the editor: the everyday actions first. */
const ACTION_ORDER: Action[] = [
  'view',
  'create',
  'update',
  'delete',
  'approve',
  'export',
  'print',
  'manage',
];

/**
 * Permissions that move money, expose many people's personal data, decide who
 * can do what, or speak to parents for the school. Granting a role that holds
 * one asks the granter for their password again, and the access review lists
 * who holds them.
 */
const SENSITIVE_ACTIONS: Partial<Record<Module, Action[]>> = {
  'school-settings': ['update', 'delete', 'manage'],
  'user-management': ['create', 'update', 'delete', 'manage'],
  'student-records': ['delete', 'export', 'manage'],
  'staff-management': ['delete', 'export', 'manage'],
  finance: ['update', 'delete', 'approve', 'export', 'manage'],
  medical: ['view', 'update', 'export', 'manage'],
  'report-cards': ['approve', 'manage'],
  communication: ['create', 'manage'],
  procurement: ['approve', 'manage'],
};

export function isKnownPermission(key: string): boolean {
  const [module, action] = key.split(':');
  return (
    (MODULES as readonly string[]).includes(module) &&
    (ACTIONS as readonly string[]).includes(action)
  );
}

export function isSensitive(key: string): boolean {
  const [module, action] = key.split(':') as [Module, Action];
  return SENSITIVE_ACTIONS[module]?.includes(action) ?? false;
}

/**
 * Every action on a module needs `view` of it: a role that can edit marks but
 * not see them is a mistake. `manage` covers everything, so needs nothing.
 */
export function needs(key: string): string[] {
  const [module, action] = key.split(':');
  return action === 'view' || action === 'manage' ? [] : [`${module}:view`];
}

/** A permission set with its implied `view`s added. */
export function withNeeds(keys: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const key of keys) {
    out.add(key);
    for (const need of needs(key)) out.add(need);
  }
  return [...out].sort();
}

export interface CatalogueEntry {
  key: string;
  action: Action;
  label: string;
  sensitive: boolean;
  needs: string[];
}

export interface CatalogueModule {
  module: Module;
  label: string;
  group: ModuleGroup;
  description: string;
  permissions: CatalogueEntry[];
}

/** The catalogue as the roles editor shows it, grouped by module. */
export function permissionCatalogue(): CatalogueModule[] {
  return MODULES.map((module) => ({
    module,
    ...MODULE_INFO[module],
    permissions: ACTION_ORDER.map((action) => {
      const key = `${module}:${action}`;
      return {
        key,
        action,
        label: ACTION_LABELS[action],
        sensitive: isSensitive(key),
        needs: needs(key),
      };
    }),
  }));
}

/** "edit exams" style wording for messages. */
export function describePermission(key: string): string {
  const [module, action] = key.split(':') as [Module, Action];
  const info = MODULE_INFO[module];
  if (!info) return key;
  const verb = action === 'manage' ? 'full control of' : ACTION_LABELS[action]?.toLowerCase();
  return `${verb} ${info.label.toLowerCase()}`;
}
