---
name: hospital-macos-ui
description: The single design authority for the hospital system UI (apps/web). Use for any screen, component, theme, RTL/LTR, i18n-presentation or visual review task in this repo, including "improve the look", "redesign this screen", "make it match macOS", "dark mode", "Arabic layout", "clean up the CSS", or "review the design". Applies the macOS frosted-glass identity (translucent blurred cards over a soft blue wallpaper, one blue accent), replaces the older Sage & Champagne and Luxury Minimal navy directions, and defines the step-by-step routine for upgrading a screen. Trigger even when the user only says "develop the look of the program" without naming a skill.
---

# Hospital UI: macOS identity

The product looks like a modern macOS app with frosted glass: translucent cards that blur a soft blue wallpaper behind them, bright 1px glass edges, a translucent source-list sidebar and toolbar, one blue accent. Arabic is the default language (RTL), English is fully supported (LTR), and light and dark themes are both mandatory.

This skill supersedes the Sage & Champagne palette in the README and the Luxury Minimal navy/gold identity in `SKILLS-INDEX.md`, `healthcare-design-orchestrator` and the `luxury-*` skills. When any of those disagree with this file, this file wins. The code already moved to macOS, so the old identities only produce screens that fight `theme.css`.

## Source of truth

`apps/web/assets/css/tokens.css` defines values. `apps/web/assets/css/theme.css` is the macOS layer and loads last on every screen. Read both before touching a screen, and change values there rather than in a screen.

| Role | Light | Dark |
|---|---|---|
| Accent | `#0A63D1` | `#4DA3FF` (text), `#0A63D1` (fills) |
| Window background | `#F5F5F7` | `#1E1E20` |
| Surface | `#FFFFFF` | `#2A2A2D` |
| Text / secondary / muted | `#1D1D1F` / `#3A3A3C` / `#636366` | `#F5F5F7` / `#D1D1D6` / `#A1A1A6` |
| Border / strong | `#E5E5EA` / `#D2D2D7` | `#3A3A3E` / `#4A4A50` |
| Success / warning / danger | `#1B6B34` / `#8A4B00` / `#A4161A` | `#5FD07F` / `#FFB454` / `#FF7A73` |

Use semantic tokens in new code: `--color-bg`, `--color-surface`, `--color-surface-soft`, `--color-surface-tint`, `--color-text-primary|secondary|muted`, `--color-border`, `--color-accent`, `--color-accent-soft`, `--color-success|warning|danger` and their `-soft` pairs, `--space-1…10`, `--radius-*`, `--card-shadow`.

`--color-midnight-navy`, `--color-champagne-gold`, `--color-warm-pearl` and the other legacy names still exist and resolve to the blue and gray values above, so old screens render correctly. They are compatibility aliases. Replace them with the semantic name whenever you edit a line that uses one, because "midnight navy" that is actually blue misleads the next reader.

## Visual rules

- One accent. Blue marks primary actions, selection, focus and links. Status colors are for status only.
- Glass surfaces. Panels, the sidebar and the toolbar are translucent and blur what is behind them. The recipe for a panel, light theme: `background: linear-gradient(160deg, rgba(255,255,255,.78), rgba(255,255,255,.42)); border: 1px solid rgba(255,255,255,.85); backdrop-filter: blur(32px) saturate(180%); box-shadow: 0 16px 40px rgba(10,50,110,.16), inset 0 1px 0 rgba(255,255,255,.95)`. Dark theme: fill `rgba(255,255,255,.14)` to `.05`, border `rgba(255,255,255,.16)`, shadow `0 16px 40px rgba(0,0,0,.45)` plus an inset top highlight of `.22`. Always include the `-webkit-` prefix for `backdrop-filter`.
- Glass needs something to blur. The window background is a wallpaper built from two soft radial blobs of the accent blue (about 38% and 42% alpha in light, 55% and 30% in dark) over `#E4EEFB` to `#F5F5F7` (light) or `#0F1013` (dark). Gradients exist only in that wallpaper and in the glass sheen. No purple or neon, no gradient buttons, no glows on controls.
- Controls on glass (buttons, inputs, segmented tracks, search) are translucent fills (`rgba(255,255,255,.72)` light, `rgba(255,255,255,.10)` dark) so they sit in the glass instead of looking pasted on.
- Radii: 8px for controls, 16 to 18px for glass panels.
- Never stack glass on glass more than once. A row or a table header inside a panel uses a hairline or a faint tint, not another blurred layer, because nested blur turns muddy and costs rendering time on workstation hardware.
- Text on glass must stay readable: check contrast against the lightest and darkest part of the wallpaper behind the card, not only against the card color. Muted text is `#55555A` in light and `#B4B4BA` in dark.
- Icons are inline SVG with `stroke="currentColor"`, 1.8 stroke width, as in `theme.js`. No emoji as icons or bullets.
- No eyebrow labels, hero kickers or "Welcome back" banners. `.eyebrow` is hidden in `theme.css` and should be removed from markup you touch.
- Controls: segmented control for 2 to 5 mutually exclusive views, `.btn` for secondary actions, `.btn-primary` once per view region, `.btn-ghost` for toolbar actions. Keep ⌘K / Ctrl+K search in the toolbar.
- Typography: system stack plus IBM Plex Sans Arabic (already in `--font-ar`). Page title 26px bold, panel title 16px semibold, table header 12px semibold muted, body 14 to 15px. Hierarchy comes from size and weight, never from extra colors.
- Numbers (money in EGP, counts, times) use `font-variant-numeric: tabular-nums` so columns align.
- Data is real or absent. Never invent metrics, trends or sparklines to fill space. If an API gives nothing, show a plain empty state with one sentence and the action that fixes it.
- Layout follows the task. A cashier inbox is a list plus a detail pane; a ward is a bed map; do not default to a row of three equal cards.
- Motion: 120 to 180ms color or shadow transitions on hover and focus. Nothing moves on hover (`transform: none`). Respect `prefers-reduced-motion`, which `theme.css` already handles.
- Fallback: wrap the glass recipe in `@supports (backdrop-filter: blur(1px))` and give browsers without it an opaque surface (`--color-surface`), since hospital-managed browsers can be old. Reduce blur to 16px on screens that render long tables.

## Arabic and English

- Direction comes from `i18n.js` (`<html lang dir>`). Never hard-code LTR.
- Use logical properties everywhere: `margin-inline-start`, `padding-inline`, `border-inline-end`, `inset-inline-start`, `text-align: start`, `float: inline-start`. Search the screen for `left`, `right`, `margin-left`, `padding-right`, `text-align: left|right` and convert each one.
- Mirror directional icons (arrows, chevrons, back, "next") under `[dir="rtl"]`. Do not mirror clocks, checkmarks, logos or media controls.
- All visible text goes through `data-i18n` / `data-i18n-placeholder` with keys in both `apps/web/i18n/ar.json` and `en.json`. A new key is added to both files in the same change. Strings built in JS use `i18n.t(key, vars)`.
- Arabic needs more line height (1.6 body) than Latin (1.45). Do not letter-space Arabic. Do not truncate Arabic with a hard character count.
- Keep Latin tokens inside Arabic text (MRN, invoice numbers, phone numbers, EGP amounts) readable with `<bdi>` or `unicode-bidi: isolate`.
- Test every change in Arabic and English. Longer English labels are the usual cause of broken toolbars and tables.

## Themes

Every color in a screen comes from a token so dark mode follows automatically. Hard-coded hex is the main cause of unreadable dark screens. Status badges use the soft pair:

```css
.status-paid   { background: var(--color-success-soft); color: var(--color-success); }
.status-voided { background: var(--color-danger-soft);  color: var(--color-danger); }
```

If a needed shade does not exist, add a token to `tokens.css` for light and dark together, then use it. Never add a one-off hex to a screen.

`tokens.css` and `theme.css` still describe the flat version of this identity. The first foundation change adds the glass tokens (`--glass-fill`, `--glass-edge`, `--glass-shadow`, `--glass-blur`, `--wallpaper`) for both themes and applies them to `.panel`, `.metric-card`, `.chart-card`, `.app-sidebar` and `.top-header` in `theme.css`. Until that lands, build screens against the tokens in this file, not against the flat values already in the CSS.

## Upgrading a screen

Work one screen at a time (`apps/web/screens/<name>/index.html`). Presentation only: markup structure, CSS and i18n keys may change; fetch calls, ids that scripts read, event handlers, form names and workflow behavior stay as they are. The repo rule is that backend, APIs, schemas and auth are untouched unless asked separately.

1. **Audit.** Grep the screen for hard-coded colors (`#[0-9a-f]{3,8}`, `rgba(`), legacy token names, `left|right`, inline `style=`, emoji, `.eyebrow`, and any local redefinition of `.panel`, `.field`, `.btn`, `.muted` or `.status-badge`. Cashier-style inline `<style>` blocks often carry old sage/navy values such as `#8a6f18`, `#4a6fa5`, `#4f735c`, `#a84a43`.
2. **Reuse before writing.** Shared classes live in `dashboard.css` and `forms.css`: `.panel`, `.panel-title`, `.metric-card`, `.list-item`, `.field`, `.btn*`, `.badge`, `.segmented`, `.page-header`, `.top-header`, `.edit-dialog`. Delete a local rule when the shared one already does the job. If three screens need the same new pattern, add it to the shared CSS instead of copying it.
3. **Restructure for the task.** Decide what the user does first on this screen and make that the largest, highest element. Group by workflow step, not by data table. Keep keyboard flow intact (tab order, Enter to submit, `autofocus` on the first field of entry screens) because reception and cashier work is keyboard-first.
4. **Keep the contracts.** Edit and print buttons must remain and work on every list or record, as the project requires. Do not remove an id or `data-*` attribute without grepping the screen's script for it.
5. **States.** Provide loading (skeleton or muted "…"), empty, error (`.message.error`, announced with `role="status"` or `role="alert"`) and disabled states for each action.
6. **Accessibility.** 4.5:1 text contrast in both themes, visible `:focus-visible` ring (accent at 45% alpha, as in `theme.css`), labels tied to inputs, `aria-current="page"` on the active nav link, 32px minimum hit area.
7. **Verify.** Serve `apps/web` (`python3 -m http.server` from that folder) and screenshot the screen in four states: Arabic light, Arabic dark, English light, English dark (set `localStorage.lang` and `localStorage.theme`, then reload). Check overflow, mirrored alignment, contrast and truncation. API-driven content may be empty without the server running; say so rather than claiming the data states were checked.
8. **Report.** In two or three sentences: what changed, which tokens or shared classes were added, and anything left undone.

## Code style for UI work

Keep CSS small and token-driven. No comments that restate the selector, no unused classes, no wrapper components that add nothing. Prefer one clear rule over a cascade of overrides. If `theme.css` has to override a screen to get the right result, fix the screen.

## UI copy

Labels say what happens: "اعتماد وتحصيل", "Approve and collect". No filler such as "Easily manage…", no exclamation marks, no marketing adjectives. Button text is a verb. Error text states what went wrong and what to do next.

## Retiring the old identities

The user decided to drop Sage & Champagne and Luxury Minimal. When asked to finish that cleanup, update these so nothing contradicts this skill: the "Design Identity" and palette sections of `README.md`, the identity lines in `.claude/SKILLS-INDEX.md` and `healthcare-design-orchestrator/SKILL.md`, and the `luxury-brand-identity`, `luxury-color-system`, `luxury-dark-theme` and `luxury-light-theme` skills (rewrite them to the macOS tokens above or remove them from the index). Make the orchestrator route visual work here first. Do this as its own change, separate from any screen work.
