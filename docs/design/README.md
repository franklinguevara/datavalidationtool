# DVT design system

How DVT looks, reads and behaves, and how to change it. The source of truth for decisions is
[`DESIGN_SPEC.md`](../../DESIGN_SPEC.md); this page tells you where each part lives in the code.

- Before and after screenshots: [`before/`](before/) and [`after/`](after/). Each page is captured
  in light at 1440 px, plus `-dark`, `-1024` and `-390` variants.
- UX audit that drove the redesign: [`ux-audit.md`](ux-audit.md).
- Design decisions: `docs/decisions.md`, D-082 to D-092.

## Swapping the provisional brand values

Crowley's official palette, typeface and photography had not been supplied when DVT was restyled.
Every stand-in is marked `PROVISIONAL` or `TODO(brand)`:

| What | Where | How to swap |
|------|-------|-------------|
| Colours | `src/styles/tokens.css` (the only file with raw colour values) | Replace the `PROVISIONAL` values in `:root` and `.dark`. Then run `npm run check:contrast`; every pair must still pass WCAG 2.2 AA. |
| Typeface | `src/app/fonts.ts` and `src/fonts/` | Add the licensed `.woff2` files to `src/fonts/` and point `localFont` at them. `--font-sans-stack` in `tokens.css` needs no change. |
| DVT wordmark | `scripts/build-logo.ts` (from `brand-src/Inter-Bold.woff`) | Put the official bold weight in `brand-src/`, update the path, then run `npm run build:logo`. It regenerates the SVGs, PNG icons, favicon, manifest and `logo-path.ts`. |
| Sign-in image | `src/components/brand/MotionPattern.tsx` | Swap in an approved Crowley operations photograph under a navy gradient (§4.2). Do not use stock photos. |

The DVT wordmark is the only logo in the product. **Never add, draw or approximate the Crowley logo.**

## Tokens (§3)

- **Colour:** `src/styles/tokens.css` defines CSS variables. `src/app/globals.css` maps them to
  Tailwind names, so components write `bg-surface`, `text-status-fail`, `border-brand`, and so on.
  - Brand: `brand`, `brand-hover`, `brand-tint`, `on-brand`, `navy`, `on-navy`, `on-navy-muted`.
  - Surfaces: `page`, `surface`, `surface-raised`, `surface-sunken`, `border`, `border-strong`,
    `border-input`.
  - Text: `foreground`, `muted-foreground`, `subtle-foreground`.
  - Status: `status-{pass,fail,error,running,accepted,skipped}`, each with a `-bg` tint.
  - Diff highlights: `diff-source`, `diff-target`. Code: `code-*`. Charts: `chart-1` to `chart-5`.
  - Microsoft sign-in button: `ms-*`.
- **Radius:** `rounded-sm` for controls, `rounded-md` for cards, `rounded-lg` for overlays.
- **Elevation:** the `--elevation-*` variables. **Motion:** `--motion-fast` and `--motion-ease`.
  All animation stops under `prefers-reduced-motion`.
- **Guards (`npm run lint`):**
  - An ESLint rule rejects hex colours in TS/TSX.
  - `scripts/check-raw-colors.mjs` rejects hex, `rgb()`, `hsl()`, `oklch()` and Tailwind palette
    classes anywhere outside `tokens.css`.
  - `scripts/check-contrast.ts` checks 138 colour pairs in both themes.
  - A literal that a browser API needs carries the comment `raw-color-ok: <reason>`.
- **Theme:** `next-themes` with class `dark`. The user picks System, Light or Dark from the
  header; the choice is remembered per browser.

## Components

| Need | Use |
|------|-----|
| Any status | `StatusBadge`, `StatusIcon`, `StatusDot` from `@/components/status`. `statusMeta()` provides the label, description, icon, tone and attention order (`byAttention`). Never colour alone. |
| Page title | `PageHeader` (breadcrumbs, h1, subtitle, actions) or `Breadcrumbs`. |
| Empty / loading / error | `EmptyState`, `TableSkeleton` / `CardsSkeleton` / `BannerSkeleton` inside `<Suspense>` placed **after** the authorization check (D-086), and `ErrorState`. |
| Form field | `Field` from `@/components/forms/Field`: label above, "Required" as text, hint, error under the field, wired with `aria-describedby`. |
| Secrets | `SecretInput` (masked, Show toggle, "•••••• Saved" + Replace) and `SecretFile` (paste or load). |
| Database settings | `ConnectionForm`: engine cards, errors shown after blur, Test connection result panel. Used by the wizard and the database sheet. |
| Checks file | `SqlFilePicker` (drop zone with parsed preview) and `IssueList` (errors and warnings with line numbers). |
| Defects | `DefectExplorer` (virtualised, URL filters, bulk bar, side panel); `DiffValue`, `NullPill`, `RawValue` and `Delta` from `defects/values.tsx`. |
| Tables | `ui/table` (bordered surface, sunken header). Wide tables scroll inside their own container. |
| Shell | `AppHeader` (navy), `Sidebar` (collapsible, remembered), `MobileNav`, `CommandMenu` (Ctrl/⌘ K, `/`, `g p`, `?`), `Footer`. |

## Status system (§5)

| Status | Label | Icon | Token |
|--------|-------|------|-------|
| Passed | Passed | CheckCircle2 | `status-pass` |
| Failed | Failed | XCircle | `status-fail` |
| Error | Couldn't run | AlertTriangle | `status-error` |
| Running | Running | Loader | `status-running` |
| Accepted | Accepted / Passed with exceptions | ShieldCheck | `status-accepted` |
| Skipped | Skipped | MinusCircle | `status-skipped` |

Lists sort by attention: Failed, then Couldn't run, then Running, then the rest.

## Voice (§7)

All UI text lives in `src/i18n/en.ts`, one object, so a translation can be added later.

- Put the key information first: "3 of 12 checks found differences".
- Use plain words: "Couldn't run", not "Execution exception".
- Use "you" and "we": "We couldn't connect".
- Write headings as outcomes: "Your source and target match".
- Make buttons verbs: "Run now", "Test connection", "Accept 12 defects".
- Explain the why when asking for input: "Accept with a reason so reviewers understand the decision".
- Use sentence case and no filler. Use no exclamation marks.
- Write error messages as what happened, then why (if known), then what to do.
- Name the object and the consequence in destructive confirmations. Type-to-confirm projects, BUs
  and reports.

## Accessibility (§8)

- `e2e/design/verify.spec.ts` covers:
  - axe on every main page and overlay, in light and dark;
  - a keyboard-only walkthrough of the main flow;
  - reduced motion;
  - the 10,000-defect explorer;
  - no page-level horizontal scroll at 390 px.
- Every interactive element gets the global 2 px brand focus outline (offset 2 px). It is set in
  `globals.css`; do not remove it per component.

## Commands

```bash
npm run lint                     # ESLint, tsc, raw-colour guard, contrast check
npm run build:logo               # regenerate the DVT wordmark and icons
SHOTS=after THEME=light WIDTH=1440 npx playwright test -c playwright.design.config.ts capture
npx playwright test -c playwright.design.config.ts verify   # axe, keyboard, motion, 10k defects, no page scroll at 390 px
```
