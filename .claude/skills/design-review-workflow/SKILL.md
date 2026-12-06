---
name: design-review-workflow
description: Structured design review workflow for hospital system screens. Use when the user asks to review, audit, check, or improve the visual quality of any UI. Follows a fixed 12-step process covering identity, RTL, LTR, themes, responsiveness, and consistency.
---

# Design Review Workflow

## Mission
Perform a rigorous, consistent design review of any screen or component in the hospital system and produce actionable corrections that bring it to the macOS glass standard.

## When to Activate
- User says “review the design”, “check this screen”, “audit the UI”, “is this good enough?”, “fix the design”, or provides a screenshot / code for visual feedback.

## When NOT to Activate
- Pure functional or backend requests with no visual component.

## 12-Step Execution Process
1. **Inspect the requested screen** — Identify what is being reviewed (page, component, state).
2. **Identify design requirements** — Map the screen to the relevant specialized skills and the official identity.
3. **Select relevant skills** — Choose only the necessary skills (orchestrator decides).
4. **Apply the approved design system** — Colors, typography, spacing, icons must match CLAUDE.md.
5. **Check Arabic RTL** — Direction, alignment, icon flipping, text flow, margins.
6. **Check English LTR** — Layout must not break when direction is LTR.
7. **Check light mode** — Correct use of Warm Pearl / White / Navy palette.
8. **Check dark mode** — Dark glass tokens used (no hard-coded hex), blue accent text readable on glass.
9. **Inspect responsive behavior** — Desktop, tablet, and key hospital workstation sizes.
10. **Review screenshots when available** — Compare against the macOS glass references.
11. **Correct visual inconsistencies** — Fix spacing, contrast, hierarchy, component reuse.
12. **Report actual results** — Clear list of issues found, changes made, and remaining risks.

## Design Rules Applied During Review
- Official palette only
- Arabic first + genuine RTL
- Both themes complete
- No generic admin look
- High contrast for medical data
- Clear visual hierarchy for clinical urgency

## Common Mistakes to Catch
- Hard-coded LTR padding/margins
- Low-contrast text on medical status
- Inconsistent card radii or shadows
- Missing dark-mode variants
- Generic blue primary colors instead of the approved navy/gold system
- Overly dense tables without hierarchy

## Quality Checklist
- [ ] Identity match (macOS glass)
- [ ] Palette compliance
- [ ] Typography correct (Arabic + English)
- [ ] RTL correct
- [ ] LTR correct
- [ ] Light theme complete
- [ ] Dark theme complete
- [ ] Spacing consistent
- [ ] Accessibility baseline
- [ ] No generic patterns

## Acceptance Criteria
The reviewed screen must meet the premium healthcare enterprise standard and pass all 12 steps without critical issues.
