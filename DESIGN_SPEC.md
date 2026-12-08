# DVT — Crowley Brand & UX Specification

**Purpose:** restyle the Data Validation Tool (DVT) so it looks and reads like a Crowley product, and raise the user experience to enterprise quality.
**Scope:** every existing screen (Phase 1) and every Phase 2 screen (sign-in, BU switcher, admin, members, saved views, audit). Visual and interaction changes only — no changes to business logic, data model or API behavior.
**Audience:** Claude Code (implementer) and the DVT team (reviewers).

---

## 0. Brand assets to collect first

Crowley's public brand guidelines (v2.0, March 2022) cover strategy and verbal identity only. The **visual** specs (exact colors, typeface) are not public. Before final sign-off, get these from Crowley Marketing & Communications and place them in `brand-assets/` (git-ignored if licensing requires):

| Asset | Needed for | Until it arrives |
|-------|-----------|------------------|
| Official color palette (HEX/RGB): primary blue(s), navy, any secondary/accent colors | Design tokens §3.1, DVT logo and favicon colors | Use the **provisional** values in §3.1, all marked `/* PROVISIONAL */`. |
| Corporate typeface name + **web licence** (or the approved digital substitute) | Typography §3.2, DVT wordmark | Use Inter (open licence) as the stand-in. |
| Photography rules from the visual section of the brand guidelines | Sign-in page | Follow §4.2 fallback. |
| 2–3 approved photographs (vessels, crews, terminals) | Sign-in page only | Solid navy panel with the subtle wave/motion pattern from §4.2. **No stock photos.** |

**The Crowley logo is not used anywhere in DVT.** The tool's logo and favicon are the **"DVT" wordmark** defined in §4.0. Crowley's brand shows through colors, typography, photography and voice.

Keep all brand values in one place (§3) so swapping provisional for official values is a one-file change.

---

## 1. Brand foundations (what DVT must express)

From Crowley's 2022 identity (agency: FutureBrand) and its verbal identity guidelines:

- **Brand idea — "Fluency in Movement."** The 2022 identity was built to convey movement and motion, and moved Crowley from its former red to a **vibrant blue**. In DVT this means: things flow — clear progress, smooth transitions, no dead ends, the next step always obvious.
- **Positioning:** "Powering possibilities for people and the planet." A 130-year-old, family-owned company that is now tech-forward and innovation-driven. DVT should feel **modern, precise and trustworthy**, not flashy.
- **Personality (verbal identity):**
  - **Expert** — confident and accessible; no jargon, few acronyms; key information first.
  - **Essential** — speak to the user as "you" and "we"; clear, concise benefits; cut filler words ("very", "really").
  - **Visionary** — show the process and emphasize results; anticipate what the user needs next.
  - **Tenacious** — headings that state the outcome; explain the "why"; end with a clear call to action.
- **Values:** Integrity, Sustainability, Determination; **Safety** is fundamental. In DVT, "safety" means preventing costly mistakes: confirmations for destructive actions, read-only by default, nothing ambiguous about data correctness.
- **Imagery** on crowley.com: real operations photography — vessels, crews, terminals. Used sparingly in DVT (sign-in page only).
- Crowley.com still shows a red theme colour (`#D23226`) from the heritage palette. In DVT, **blue is the brand colour; red is reserved for failures and destructive actions** (§3.1).

---

## 2. Design principles for DVT

1. **Status first.** Every screen answers "Is my data OK?" before anything else. Pass/fail, open defects, and what needs attention lead every page.
2. **Brand frames, data leads.** Crowley blue/navy for the app shell, primary actions and focus; the content area stays calm and neutral so data and status colours stand out.
3. **Flow forward** ("Fluency in Movement"). Every page has one obvious primary action; multi-step tasks use steps with clear progress; running work shows live progress; empty states say what to do next.
4. **Prevent mistakes.** Inline validation, safe defaults, confirmation that names the thing being destroyed, undo where possible.
5. **Dense but readable.** Users scan thousands of defects; optimise tables for scanning (alignment, monospace values, sticky headers, filtering) without cramping.
6. **Accessible by default.** WCAG 2.2 AA everywhere, keyboard-complete, never colour alone.

---

## 3. Design tokens

Implement tokens as CSS custom properties in `src/styles/tokens.css`, mapped into the Tailwind theme and the shadcn/ui theme variables (`--primary`, `--background`, etc.). **No hard-coded colours, font sizes or spacing in components** — add an ESLint/stylelint rule or a CI grep that fails on raw hex values outside `tokens.css`.

### 3.1 Colour

Roles first, values second. Values marked PROVISIONAL must be replaced with the official palette (§0); re-check every contrast pair after replacing.

| Token | Role | Light value | Dark value |
|-------|------|-------------|------------|
| `--brand-primary` | Primary buttons, links, active nav, focus ring | `#0057B8` PROVISIONAL (vibrant blue) | `#4C9BF0` PROVISIONAL |
| `--brand-primary-hover` | Hover/pressed | `#00479A` PROVISIONAL | `#71B1F4` PROVISIONAL |
| `--brand-navy` | App header/sidebar, sign-in panel | `#0A2240` PROVISIONAL | `#0A1A30` PROVISIONAL |
| `--brand-on-navy` | Text/icons on navy | `#FFFFFF` | `#FFFFFF` |
| `--brand-tint` | Selected rows, subtle highlights | `#E8F1FB` PROVISIONAL | `#13294A` PROVISIONAL |
| `--bg` / `--surface` / `--surface-raised` | Page, cards, popovers | `#F6F8FA` / `#FFFFFF` / `#FFFFFF` | `#0B1220` / `#111A2B` / `#16213A` |
| `--border` / `--border-strong` | Dividers, inputs | `#E2E8F0` / `#CBD5E1` | `#24324D` / `#33456A` |
| `--text` / `--text-muted` / `--text-subtle` | Body, secondary, hints | `#0F172A` / `#475569` / `#64748B` | `#E6EDF7` / `#A8B4C7` / `#8391A7` |
| `--status-pass` | PASS / PASSED | `#1E7F4F` | `#4CC38A` |
| `--status-fail` | FAIL / FAILED, destructive | `#C62828` | `#F26B6B` |
| `--status-error` | ERROR (could not run) | `#B45309` | `#F0A04B` |
| `--status-running` | RUNNING | `--brand-primary` | `--brand-primary` |
| `--status-accepted` | ACCEPTED / PASSED WITH EXCEPTIONS | `#6D28D9` | `#A78BFA` |
| `--status-skipped` | SKIPPED, disabled | `#64748B` | `#94A3B8` |

Rules:
- Each status token also has a `-bg` tint (≈10% on light, ≈20% on dark) for badges and row highlights.
- **Brand red is never used in the UI chrome.** Red always means "failed" or "destructive", so it must not appear decoratively.
- Text contrast ≥ 4.5:1, large text and UI component boundaries ≥ 3:1, in both themes. Add an automated contrast check over all token pairs (`scripts/check-contrast.ts`).
- Charts use a fixed categorical order starting with `--brand-primary` and `--brand-navy`, then neutral-compatible hues. Status charts use the status tokens.
- **Light theme is the default**; dark theme via a user toggle (system / light / dark), saved per user.

### 3.2 Typography

- **Family:** `--font-sans`: official Crowley typeface if a web licence exists, else **Inter**; fallback `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. `--font-mono`: **JetBrains Mono** (or `ui-monospace`) for SQL, keys, values, IDs.
- Load fonts with `next/font` (self-hosted, `display: swap`).
- **Scale** (rem, 16 px base): `xs 0.75 / sm 0.875 / base 1 / lg 1.125 / xl 1.25 / 2xl 1.5 / 3xl 1.875`. Page title `2xl` semibold; section title `lg` semibold; table text `sm`; numbers use `font-variant-numeric: tabular-nums`.
- Line length ≤ 75 characters for prose; sentence case for headings and buttons (no ALL CAPS except small labels with letter-spacing).

### 3.3 Spacing, shape, elevation

- 4 px base grid: `1=4, 2=8, 3=12, 4=16, 6=24, 8=32, 12=48`.
- Radius: `--radius-sm 4px` (inputs, badges), `--radius 8px` (cards, buttons), `--radius-lg 12px` (dialogs, sheets).
- Elevation: flat cards with 1 px border by default; shadow only for popovers, dialogs and sticky headers when scrolled.
- Layout: max content width 1440 px; 24 px page gutters (16 px below 768 px).

### 3.4 Motion ("Fluency in Movement", applied with restraint)

- Durations: `--motion-fast 120ms` (hover, toggles), `--motion-base 200ms` (dropdowns, tabs), `--motion-slow 320ms` (sheets, dialogs). Easing: `cubic-bezier(0.2, 0, 0, 1)`.
- Motion explains change: sheets slide from the edge they're anchored to; new run rows fade/slide in; progress bars move smoothly.
- RUNNING status uses a gentle animated indicator (moving bar or pulse), never a fast spinner.
- Respect `prefers-reduced-motion`: replace movement with instant changes or opacity only.
- No decorative or looping animation anywhere else.

### 3.5 Iconography

`lucide-react` (already used by shadcn/ui), 16 px in tables, 20 px in buttons/nav, stroke 1.75. Every status has a fixed icon: PASS `CheckCircle2`, FAIL `XCircle`, ERROR `AlertTriangle`, RUNNING `Loader` (animated), SKIPPED `MinusCircle`, ACCEPTED `ShieldCheck`. Icons that act as buttons need an `aria-label` and tooltip.

---

## 4. Brand application

### 4.0 DVT logo and favicon

The tool's only logo is the wordmark **"DVT"**. The same design is used for the favicon and app icons.

**Wordmark**
- Text: `DVT` — uppercase, no other words, symbols or graphics inside the logo.
- Typeface: `--font-sans` (official Crowley typeface if licensed, else Inter), **Bold (700)**, letter-spacing `-0.02em`.
- Colors:
  - On navy or dark backgrounds (header, sign-in panel, dark theme): `--brand-on-navy` (white).
  - On light backgrounds (print/exports, light surfaces): `--brand-primary`.
  - One-color fallback (monochrome print): black or white only.
- Sizes: header 24 px cap height (≈ 32 px font size); sign-in page 48 px font size; minimum 16 px font size.
- Clear space: at least the height of the letter "D" on all sides; nothing (text, dividers, icons) inside that space.
- Don'ts: no outlines, gradients, shadows, rotation, stretching, or recoloring outside the colors above; don't add "Crowley" or a tagline inside the logo.
- Optional descriptor **next to** (not part of) the logo, separated by the clear space: "Data Validation Tool" in `--text-muted` / 70% white, regular weight, shown at widths ≥ 1280 px.

**Implementation**
- Create `src/components/brand/DvtLogo.tsx` (props: `size`, `tone: 'onDark' | 'onLight' | 'mono'`, `withDescriptor`). It renders an inline SVG with `role="img"` and `aria-label="DVT – Data Validation Tool"`.
- Build the SVG with the letters **converted to paths** (script `scripts/build-logo.ts` using `opentype.js` and the chosen font file), so the logo looks identical everywhere and doesn't depend on fonts loading. Output: `public/brand/dvt-logo.svg` (blue), `dvt-logo-white.svg`, `dvt-logo-black.svg`. Re-run the script when the official typeface arrives.
- The logo in the header links to the user's projects home.

**Favicon and app icons**
- Design: `DVT` in white (paths, same weight) centered on a `--brand-primary` square with 20% corner radius; letters fill ~70% of the width.
- Files (Next.js App Router conventions, generated by the same script):
  - `src/app/icon.svg` (scalable favicon)
  - `src/app/favicon.ico` (16, 32, 48 px)
  - `src/app/apple-icon.png` (180 px)
  - `public/brand/icon-192.png`, `public/brand/icon-512.png` + `manifest.webmanifest` (`name: "DVT – Data Validation Tool"`, `short_name: "DVT"`, `theme_color` = `--brand-navy`, `background_color` = `--bg`)
- **Legibility check at 16 px is required:** for the 16 px and 32 px sizes use slightly heavier strokes / tighter spacing tuned by hand in the script if the three letters blur; the letters stay "DVT" (no single-letter variant).
- The favicon is static (no status dots or badges).

### 4.1 App shell
- **Header (64 px, `--brand-navy`):** DVT logo (white, left, with clear space) · optional descriptor "Data Validation Tool" · BU switcher (Phase 2) · global search/command (§6.9) · theme toggle · user menu.
- **Left sidebar (collapsible, 240 px / 64 px icons-only):** Projects, Saved views, Members, Audit, Admin — only items the user may access. Active item: `--brand-primary` indicator bar + tinted background.
- Browser title: `{Page} · DVT`. Favicon: the DVT icon from §4.0.
- Small footer on content pages: "Crowley · Data Validation Tool · v{version}" + link to help/docs.

### 4.2 Sign-in page (Phase 2)
- Split layout: left 40% navy panel with an approved Crowley operations photograph under a navy gradient overlay (or the fallback motion pattern: subtle, low-contrast flowing lines in `--brand-primary` at ≤10% opacity), the white DVT logo (48 px) with the descriptor "Data Validation Tool", and the line "Verify every migration with confidence."
- Right: "Sign in with Microsoft" primary button (Microsoft's official sign-in button styling rules apply), small "Emergency admin sign-in" link, help text "Use your Crowley Microsoft account."
- Below 1024 px: the photo panel becomes a slim navy header band.

### 4.3 Exports and print
- Print view and any PDF/CSV-adjacent artefacts: DVT logo (blue, or black for monochrome) top-left, report title, project, run date/time with timezone, page numbers, footer "Generated by DVT · Crowley".

---

## 5. Status system (one source of truth)

Create `src/components/status/` with `StatusBadge`, `StatusIcon`, `StatusDot` and a `statusMeta` map (label, icon, token, description). Use it everywhere — lists, reports, charts, exports.

| Status | Label | Description (tooltip) |
|--------|-------|-----------------------|
| PASS / PASSED | Passed | Source and target match. |
| FAIL / FAILED | Failed | Differences found between source and target. |
| ERROR | Couldn't run | A query or connection failed, so we couldn't compare. |
| RUNNING | Running | Validation in progress. |
| SKIPPED | Skipped | Not run because a previous run was still in progress. |
| ACCEPTED | Accepted | All differences were reviewed and accepted. |
| PASSED_WITH_EXCEPTIONS | Passed with exceptions | Passed after accepted differences. |

Badges always show **icon + text**. Colour is never the only signal.

---

## 6. UX requirements by area

### 6.1 Projects home (per BU)
- **Summary strip** at the top: Projects · Failing now · Couldn't run · Runs in last 24 h · Next scheduled run. Each is a filter shortcut for the table below.
- Table: project name (+ source → target with engine icons), last run status + relative time ("2 h ago", exact time on hover), open defects, mini sparkline of the last 10 run results, schedule ("Twice daily · 06:00, 18:00 CST"), next run, enabled toggle.
- Default sort: needs attention first (Failed, Couldn't run), then most recent.
- Search box + filters (status, engine, schedule) as removable chips; state kept in the URL.
- **Empty state:** short explanation of what DVT does, illustration-free, with the "Create your first project" primary button and a link to the checks file format guide.

### 6.2 Create / edit project → 4-step wizard
Steps: **1 Project** · **2 Source database** · **3 Target database** · **4 Schedule & review**.
- Step indicator at the top (clickable for completed steps); "Back"/"Continue" at the bottom; "Save as draft" not required.
- Engine chosen as **cards with engine logos/icons** (PostgreSQL, MySQL, SQL Server, Snowflake); fields adapt instantly.
- Inline validation on blur, error text under the field ("Port must be a number between 1 and 65535").
- **Test connection** is part of each database step: button shows progress, then a result panel (✓ Connected · PostgreSQL 16.2 · 84 ms, or a plain-language error with "Show details"). Strongly encourage, don't force: "Continue without testing" is a secondary link.
- **Checks file**: large drop zone → parsed preview table (check name, key, options) with errors/warnings and line numbers; target step shows pairing status against source ("5 of 5 checks matched").
- Review step: summary cards for each section with "Edit" links, plus next 5 run times.
- Editing an existing project reuses the same step components inside the database side sheet (Phase 1 §11.3) — not the wizard.

### 6.3 Project overview
- Header: name, status of latest run (large badge), "Run now" primary button (disabled with tooltip while a run is in progress), overflow menu for secondary actions (edit schedule, disable, delete).
- Two database cards side by side with an arrow between them (source → target), showing label, engine, host/db, last test result and time.
- Tabs: **Runs** (default) · **Checks** · **Accepted differences** (Phase 2) · **Settings**.
- Runs tab: timeline-style table, live-updating while running with a progress bar "Check 3 of 12 — orders_by_month".

### 6.4 Run report — the most important screen
- **Verdict banner** at the top: big status, one-sentence summary ("3 of 12 checks found differences — 1,248 defects, 0 accepted"), run time, duration, trigger, sign-off state (Phase 2), Export menu.
- **Check summary**: compact table sorted Failed → Couldn't run → Passed; each row shows source rows vs target rows, defects by type as small counts, and duration. Clicking a row opens its detail without leaving the page (master–detail split or anchored section).
- **Defect detail:**
  - Filter chips by defect type with counts; column filter; search by key.
  - **Side-by-side diff** for VALUE_MISMATCH: key · column · source value · target value, with the differing characters/numbers highlighted (character-level diff for strings, delta shown for numbers: "+0.50 (0.4%)").
  - MISSING_IN_TARGET / MISSING_IN_SOURCE rows show the full row in an expandable panel.
  - Monospace for values; `NULL` shown as a styled pill, empty string shown as `""` — never confused.
  - Virtualised rows (smooth with 10,000 rows); sticky header; column resize; copy-cell on click with toast "Copied".
  - Capped results banner: "Showing the first 10,000 of 123,456 defects. Export CSV for the full list stored, or add an aggregate check."
- **Couldn't run** checks show which side failed, the plain-language error, and the raw error in a collapsible block with copy button.
- Phase 2 actions (accept, comment, sign off) live in a right-side panel per defect and a bulk action bar that appears when rows are selected.

### 6.5 Feedback, loading and errors
- Skeletons for initial loads (match the final layout); inline spinners only inside buttons.
- Toasts for completed background actions ("Run started" with "View" action); inline messages for form errors; full-page error with retry for failed page loads.
- Error messages follow the pattern **what happened → why (if known) → what to do**: "We couldn't connect to Target database. The server refused the connection on port 5432. Check the host and port, or ask your DBA whether DVT's IP is allowed."
- Destructive confirmations name the object and consequence: "Delete project 'Finance GL migration'? Its 42 runs and reports will be deleted. This can't be undone." Type-to-confirm for projects and BUs.

### 6.6 Forms
- Labels above fields, helper text under labels when needed, required marked with "Required" text (not just `*`).
- Secrets: masked with a "Show" toggle while typing; saved secrets show "•••••• Saved" + "Replace".
- Primary action bottom-right, secondary to its left; `Enter` submits single-field dialogs only.

### 6.7 Time, numbers, language
- All times show the project's timezone abbreviation; relative times in lists ("5 min ago") with absolute on hover.
- Numbers use thousands separators and tabular figures; durations as "1 min 12 s".
- Microcopy per §7. Keep all UI strings in `src/i18n/en.ts` (one object) so a Spanish translation can be added later without code changes.

### 6.8 Responsiveness
- Designed for desktop 1280–1920 px; fully usable at 1024 px.
- Reports, runs history and saved views are **readable on tablet and phone** (cards instead of wide tables, horizontal scroll inside tables only). Creating/editing projects shows a note on small screens: "Best on a larger screen" but still works.

### 6.9 Navigation & keyboard
- Breadcrumbs on every page below the header (BU › Project › Run).
- Command menu (`Ctrl/⌘ K`): jump to project, run now, go to saved views/members/admin.
- Shortcuts: `/` focus search, `g p` projects, `?` shortcut help. Shortcuts never fire while typing in inputs.
- Every interactive element reachable and operable by keyboard with a visible 2 px `--brand-primary` focus ring (offset 2 px).

---

## 7. Voice and microcopy (Crowley verbal identity applied)

| Rule | Do | Don't |
|------|----|-------|
| Key information first | "3 checks failed in Finance GL migration" | "The validation process has completed and some checks did not pass" |
| Plain words, few acronyms | "Couldn't run" | "Execution exception" |
| You / we | "We couldn't reach your Snowflake account" | "Connection to Snowflake account failed" |
| Outcome-led headings | "Your source and target match" | "Results" |
| Explain the why | "Accept with a reason so reviewers understand the decision" | "Reason required" |
| Clear calls to action | Buttons are verbs: "Run now", "Test connection", "Accept 12 defects" | "OK", "Submit", "Yes" |
| No filler | "Saved" | "Your changes have been successfully saved!" |

Sentence case everywhere. No exclamation marks except success of a first-time action (e.g., first project created).

---

## 8. Accessibility (WCAG 2.2 AA)

- Contrast per §3.1; automated check in CI.
- Semantic HTML: real `<table>` with `<th scope>` for data tables (virtualisation must keep ARIA row/col counts), headings in order, landmarks (`header`, `nav`, `main`).
- Live regions: run progress and toasts announced via `aria-live="polite"`; errors on submit move focus to the first invalid field and announce a summary.
- Dialogs/sheets trap focus and return it on close (shadcn/Radix default — don't break it).
- Target size ≥ 24×24 px; no hover-only information (tooltips also on focus).
- `axe-core` checks in Playwright for every main page; zero serious/critical violations.

---

## 9. Implementation approach

1. **Audit:** run the app with seeded demo data, capture Playwright screenshots of every page and key state (empty, loading, error, running, failed report, capped defects) in light mode → `docs/design/before/`. Write `docs/design/ux-audit.md`: issues found per page mapped to this spec.
2. **Tokens & theme:** `tokens.css`, Tailwind config, shadcn theme variables, fonts, dark mode toggle, contrast script, raw-colour lint rule.
3. **Foundations:** app shell, status components, empty/skeleton/error components, toast conventions, i18n strings file, breadcrumb, command menu.
4. **Screens** in this order: Run report → Projects home → Project overview → Wizard → Database sheet → (Phase 2) Sign-in, Members, Saved views, Audit, Admin.
5. **Verify:** `after` screenshots next to `before`, axe checks, keyboard-only walkthrough of the main flow, reduced-motion check, 1024 px and 390 px widths, dark mode.
6. Add `docs/design/README.md`: tokens, components, status system, voice rules, and how to swap provisional brand values.

Constraints:
- Stay on Tailwind + shadcn/ui + lucide; allowed additions: `@tanstack/react-virtual` (tables), `cmdk` (command menu, already a shadcn dependency), `recharts` (if not already used) — nothing else without noting why in `docs/decisions.md`.
- No changes to API contracts, database schema or business logic. All existing tests must still pass; update UI tests/selectors that change and prefer `getByRole` selectors.
- The DVT wordmark (§4.0) is the only logo. Do not add, draw or approximate the Crowley logo anywhere.
- No stock photography; only approved Crowley images.

---

## 10. Acceptance criteria

1. All colours, type, spacing, radius and motion come from tokens; CI fails on raw hex values in components.
2. Swapping the provisional palette and font for official values touches only `tokens.css` and the font loader.
3. App shell, sign-in page and exports use the DVT wordmark and Crowley colours per §4; the favicon and app icons are the DVT icon, legible at 16 px; the Crowley logo appears nowhere.
4. Every status in DVT uses the shared status components with icon + text.
5. The run report shows a verdict banner, failing checks first, side-by-side diffs with highlighted differences, and handles 10,000 defects smoothly.
6. Project creation is a 4-step wizard with inline validation, connection tests and parsed checks preview.
7. Every page has designed empty, loading and error states.
8. WCAG 2.2 AA: axe shows zero serious/critical issues; full keyboard operation; reduced motion respected; light and dark themes pass contrast.
9. UI copy follows §7; all strings live in `src/i18n/en.ts`.
10. Before/after screenshots and the UX audit are committed under `docs/design/`.
