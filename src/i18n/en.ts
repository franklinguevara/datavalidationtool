/**
 * DVT user interface strings (DESIGN_SPEC §6.7, §7). One object so a translation (e.g. es.ts with
 * the same shape) can be added later without code changes.
 *
 * Voice (§7): key information first, plain words, "you" and "we", outcome-led headings,
 * verbs on buttons, no filler, sentence case, no exclamation marks.
 */

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const en = {
  app: {
    name: 'DVT',
    fullName: 'DVT – Data Validation Tool',
    descriptor: 'Data Validation Tool',
    tagline: 'Verify every migration with confidence.',
    footer: (version: string) => `Crowley · Data Validation Tool · v${version}`,
    help: 'Help and docs',
    skipToContent: 'Skip to main content',
  },

  common: {
    cancel: 'Cancel',
    close: 'Close',
    save: 'Save',
    saved: 'Saved',
    edit: 'Edit',
    delete: 'Delete',
    back: 'Back',
    continue: 'Continue',
    retry: 'Try again',
    copy: 'Copy',
    copied: 'Copied',
    required: 'Required',
    optional: 'Optional',
    none: '—',
    yes: 'Yes',
    no: 'No',
    loading: 'Loading…',
    showDetails: 'Show details',
    hideDetails: 'Hide details',
    more: 'More actions',
    search: 'Search',
    clearFilters: 'Clear filters',
    removeFilter: (label: string) => `Remove filter: ${label}`,
    show: 'Show',
    hide: 'Hide',
    secretSaved: '•••••• Saved',
    replace: 'Replace',
    bestOnLargerScreen: 'Best on a larger screen',
  },

  shell: {
    mainNav: 'Main',
    businessUnit: 'Business unit',
    chooseBu: 'Choose a business unit',
    archived: 'archived',
    systemAdmin: 'System Admin',
    emergencyAdmin: 'Emergency admin',
    signOut: 'Sign out',
    account: 'Account',
    theme: 'Theme',
    collapseNav: 'Collapse navigation',
    expandNav: 'Expand navigation',
    breadcrumb: 'Breadcrumb',
    nav: {
      projects: 'Projects',
      views: 'Saved views',
      members: 'Members',
      audit: 'Audit log',
      admin: 'Administration',
      adminBus: 'Business units',
      adminUsers: 'Users',
      adminSystemAdmins: 'System admins',
      adminDeleted: 'Deleted reports',
      adminAudit: 'Audit log (all)',
      adminStatus: 'Settings and status',
    },
  },

  command: {
    open: 'Search or jump to…',
    shortcut: 'Ctrl K',
    placeholder: 'Type a project name or a command…',
    empty: 'No matches.',
    projects: 'Projects',
    actions: 'Actions',
    goTo: 'Go to',
    runNow: (project: string) => `Run ${project} now`,
    runStarted: 'Run started',
    view: 'View',
    shortcutsTitle: 'Keyboard shortcuts',
    shortcuts: [
      { keys: ['Ctrl', 'K'], label: 'Open the command menu' },
      { keys: ['/'], label: 'Search this page' },
      { keys: ['g', 'p'], label: 'Go to projects' },
      { keys: ['?'], label: 'Show keyboard shortcuts' },
    ],
  },

  status: {
    PASS: { label: 'Passed', description: 'Source and target match.' },
    PASSED: { label: 'Passed', description: 'Source and target match.' },
    FAIL: { label: 'Failed', description: 'Differences found between source and target.' },
    FAILED: { label: 'Failed', description: 'Differences found between source and target.' },
    ERROR: { label: "Couldn't run", description: "A query or connection failed, so we couldn't compare." },
    RUNNING: { label: 'Running', description: 'Validation in progress.' },
    SKIPPED: { label: 'Skipped', description: 'Not run because a previous run was still in progress.' },
    ACCEPTED: { label: 'Accepted', description: 'All differences were reviewed and accepted.' },
    PASSED_WITH_EXCEPTIONS: { label: 'Passed with exceptions', description: 'Passed after accepted differences.' },
    OPEN: { label: 'Open', description: 'Not reviewed yet.' },
    NONE: { label: 'No runs yet', description: 'This project has not run yet.' },
  },

  states: {
    notFoundTitle: "We can't find that page",
    notFoundBody: "It may have been deleted, removed by run retention, or you don't have access to it.",
    notFoundAction: 'Go to projects',
    forbiddenTitle: "You don't have access to this",
    forbiddenBody: 'Your role in this business unit does not allow this action. Ask a BU Owner or Admin if you need access.',
    errorTitle: "We couldn't load this page",
    errorBody: 'Something went wrong on our side. Trying again usually works; if it keeps happening, share the reference below with your DVT administrator.',
    errorReference: 'Reference',
  },

  time: {
    justNow: 'just now',
    minutesAgo: (n: number) => `${n} min ago`,
    hoursAgo: (n: number) => `${n} h ago`,
    daysAgo: (n: number) => plural(n, 'day', 'days') + ' ago',
    inMinutes: (n: number) => `in ${n} min`,
    inHours: (n: number) => `in ${n} h`,
    inDays: (n: number) => `in ${plural(n, 'day', 'days')}`,
  },

  plural,
} as const;

export type Strings = typeof en;
export const t = en;
