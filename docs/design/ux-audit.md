# DVT UX audit (before restyle)

Screenshots: `docs/design/before/` (light mode, 1440 px, seeded demo data; capture script
`e2e/design/capture.spec.ts`, run with `SHOTS=before npx playwright test -c playwright.design.config.ts`).
Each issue cites the DESIGN_SPEC section it violates. Severity: **H** high (correctness of reading
or brand), **M** medium, **L** low.

## Top 10

| # | Issue | Spec | Sev |
|---|-------|------|-----|
| 1 | No Crowley brand anywhere: monochrome shadcn defaults (black primary buttons), no navy shell, no DVT wordmark or favicon | §3.1, §4.0, §4.1 | H |
| 2 | Run report has no verdict banner: a page title "Run report" + small badge; the one-sentence outcome ("7 of 7 checks found differences — 21 defects") is missing and metadata dominates the fold | §6.4 | H |
| 3 | Status vocabulary is raw enum text in uppercase (`FAIL`, `ERROR`, `RUNNING`, `PASSED`) with ad-hoc glyphs (`×`, `!`, `●`); "Couldn't run" never appears; no shared `statusMeta`, no tooltips | §5, §7 | H |
| 4 | Value mismatches are plain text: no highlighted characters, no numeric delta ("250 → 255" with no "+5 (2.0%)"); NULL rendered as italic text, close to real values | §6.4 | H |
| 5 | Project creation is one long form with three sections and a bullet list of blockers at the bottom, not the 4-step wizard; engine is a `<select>`, not cards | §6.2 | H |
| 6 | No tokens: colours, radii and fonts come from shadcn's neutral oklch defaults and Tailwind palette classes in components; no dark mode toggle, no contrast check, no lint guard on raw colours | §3, §10.1–2 | H |
| 7 | Projects home has no summary strip, no attention-first sort, no search/filter chips, no sparkline or open-defect count; times are absolute ("Dec 8, 2026, 19:30 UTC") | §6.1, §6.7 | M |
| 8 | Breadcrumbs are plain text without the BU level; no command menu (`Ctrl/⌘ K`) or keyboard shortcuts | §6.9 | M |
| 9 | Run report actions are a row of equal-weight text links (sign off, delete, CSV, JSON, print); "Delete report" sits beside exports with no visual danger cue; no Export menu | §2.3, §6.4 | M |
| 10 | Copy uses engineering terms and no "you/we": "Errored", "Durations (source / tar…" (truncated header), "Error on the target side / connection failed: …", "Not found — This project or run does not exist" | §7, §6.5 | M |

## By page

### Sign-in (`01`, `02`)
- Plain centred card on grey; no navy panel, no wordmark, no "Verify every migration with confidence." line, no help text "Use your Crowley Microsoft account." (§4.2) — **H**
- Microsoft button is a generic black button, not Microsoft's sign-in styling (§4.2) — M
- Emergency sign-in page has the same generic card; error and TOTP states unstyled (§6.5) — L

### App shell (all signed-in pages)
- White header with text title "Data Validation Tool"; should be 64 px navy header with the white DVT wordmark linking to projects home (§4.0, §4.1) — **H**
- BU switcher is a native `<select>` showing "Finance — Project Maintainer"; role text clutters it; "Choose…" placeholder on admin pages (§4.1) — M
- No theme toggle, no command menu trigger; user menu is name + email + "Sign out" button inline (§4.1, §6.9) — M
- Sidebar is not collapsible, has no icons, active item is a grey fill without the brand indicator bar (§4.1) — M
- No footer with version and help link (§4.1) — L
- Browser title not consistently `{Page} · DVT`; favicon is the Next.js default (§4.0, §4.1) — M

### Projects home (`10`, `11`, `12`)
- No summary strip (Projects · Failing now · Couldn't run · Runs in last 24 h · Next scheduled run) (§6.1) — M
- Sorted by name, so the failing project is not first; no search or filter chips (§6.1) — M
- Last-run column shows uppercase badge + absolute timestamp; no relative time, no sparkline, no open defects (§6.1, §6.7) — M
- Schedule column says "Manual only"; scheduled rows don't show timezone abbreviation (§6.7) — L
- Enabled toggle is black (shadcn default), label "Enabled" repeated on every row (§3.1) — L
- Empty state is good copy but generic styling; lacks link to the checks file format guide (§6.1) — L

### Project overview (`20`–`23`)
- Header buttons: "Run now" (black), "Edit schedule", "Delete" (pink) all at the same level; no overflow menu; latest status not shown as a large badge in the header (§6.3) — M
- Database cards are side by side but without the source → target arrow; "Last test: Not tested" has no action (§6.3) — L
- Sections stacked (Databases, Checks, Accepted differences, Runs) instead of tabs Runs · Checks · Accepted differences · Settings; runs appear last, below the fold (§6.3) — M
- Running project shows "RUNNING" badge but no progress bar "Check 3 of 12 — orders_by_month" (§6.3, §3.4) — M
- Check rows show `× FAIL`, disabled check rendered in grey only (§5) — L

### Run report (`30`–`35`) — most important screen
- No verdict banner; status is a small pill next to "Run report" (§6.4) — **H**
- Metric tiles say "Errored" and use the same neutral style for Failed/Passed; counts have no status colour or icon (§5, §7) — M
- Check summary sorted by name, not Failed → Couldn't run → Passed; durations header truncated "Durations (source / tar" at 1440 px (§6.4) — M
- Defect table: filters need a "Filter" button press; type filter is a `<select>`, not chips with counts; no search by key (§6.4) — M
- Value mismatch has no diff highlighting or numeric delta; NULL is italic grey text (§6.4) — **H**
- Missing-in-target rows show `NULL / NULL` in value columns instead of the full row in an expandable panel (§6.4) — M
- Capped banner says "Showing first 5 of 6 defects." with no guidance (§6.4 copy: "Export CSV for the full list stored, or add an aggregate check.") — M
- Couldn't-run check shows a yellow box with "Error on the target side / connection failed: target: …" — raw text, no side label, no collapsible raw error or copy button (§6.4, §6.5) — M
- Accept/Un-accept are grey buttons above the table; no bulk action bar on selection, no per-defect side panel (§6.4) — M
- Comment form always open at the bottom of each check; grey "Comment" button looks disabled (§6.6) — L
- Print view lacks the DVT logo, page numbers and "Generated by DVT · Crowley" footer (§4.3) — M

### New project (`40`)
- Single page with "1. Project / 2. Databases / 3. Schedule"; should be a 4-step wizard with step indicator and Back/Continue (§6.2) — **H**
- Engine is a `<select>`; Test connection result is text below the button, no "✓ Connected · PostgreSQL 16.2 · 84 ms" panel (§6.2) — M
- Blockers listed as small bullets at the bottom ("Project: name is required", "Database is required (+3 more)") instead of inline validation on blur under each field (§6.2, §6.6) — M
- Required fields not marked "Required" (§6.6) — M
- Timezone is a free text input (§6.6) — L
- No "Best on a larger screen" note at small widths (§6.8) — L

### Saved views (`50`, `51`)
- Header actions are equal-weight text links ("CSV: latest status", "CSV: runs", "Delete view") (§2.3) — M
- Chart colours are hard-coded saturated reds/oranges; legend dots carry meaning by colour + text but charts don't use status tokens or the categorical order (§3.1) — M
- Dates repeated in every row "Dec 8, 2026, 19:30 UTC"; no relative time (§6.7) — L

### Members (`60`, `61`)
- Status "Invited" pill is neutral; owner lock is an emoji that renders as a tofu box "BU Owner ▯" where no emoji font is installed; use a lucide `Lock` icon (§3.5) — M
- "Add people" button floats on its own row above the table, not aligned with the title (§2.3) — L
- Remove is a plain text button beside Edit; destructive not distinguished (§3.1) — L

### Audit (`70`, `85`)
- Dense filter row of native controls; severity shown as text only (§5) — L

### Admin (`80`–`84`)
- "Settings and status" shows Graph "OK — Graph token obtained" as plain text; health items have no status icon (§5) — L
- Business units and users tables: same generic styling; role chips mixed case (§3) — L
- Deleted reports: "Restore" available text link, deadline in absolute UTC (§6.7) — L

### Error and empty states (`90`, `91`, `11`)
- Not-found copy "This project or run does not exist. It may have been deleted, or removed by run retention." is fine but lacks the what → why → what-to-do pattern and a primary action button (§6.5) — L
- No designed loading skeletons (removed in D-080 to keep real HTTP 404s); spec requires skeletons for initial loads (§6.5) — M
- No full-page error with retry for failed page loads (`error.tsx`) (§6.5) — M

### Cross-cutting
- No `src/i18n/en.ts`; strings are inline in ~60 components (§6.7, §10.9) — M
- Fonts: system stack only; no Inter / JetBrains Mono via `next/font` (§3.2) — M
- Focus ring is shadcn's grey ring, not the 2 px brand ring with 2 px offset (§6.9) — M
- No responsive treatment: tables overflow at 390 px; no card layout for runs/reports on phones (§6.8) — M
- No `prefers-reduced-motion` handling (§3.4) — L
