---
name: anti-generic-design
description: Avoiding generic dashboard and admin template designs. Use when a screen risks looking like a standard Bootstrap/Tailwind admin template.
---

# Anti Generic Design

## Specialization
Avoiding generic dashboard designs

## Mission and Responsibilities
Protect the project from looking like a generic SaaS admin panel. Push toward quiet luxury healthcare aesthetics.

You are responsible for applying this specialization with extreme consistency to the Specialized Hospital Management System while strictly obeying the official Luxury Minimal — Quiet Elegance identity defined in `.claude/CLAUDE.md`.

## When to Activate This Skill
Any dashboard or list screen that feels template-like.

## When NOT to Activate It
Highly specialized clinical visualizations that already look unique.

## Required Working Methodology
1. Always start from the official color palette, typography, and bilingual rules.
2. Prefer existing design tokens over hard-coded values.
3. Design for Arabic (RTL) as the default, then verify English (LTR).
4. Ensure both light and dark themes are considered.
5. Favor clarity and reduced cognitive load for clinical users.
6. Reject generic admin-template patterns.

## Step-by-Step Execution Process
1. Clarify the exact design goal for this specialization.
2. Review relevant existing tokens and components.
3. Apply the specialization rules to the current request.
4. Check Arabic RTL and English LTR impact.
5. Verify light and dark theme compatibility.
6. Produce concrete recommendations or code changes.
7. List any remaining risks or follow-up items.

## Design Rules and Technical Standards
- Colors: only from the approved palette (Midnight Navy, Deep Navy, Warm Pearl, Pure White, Champagne Gold, Soft Sage, Muted Blue, Graphite, Soft Gray).
- Typography: Alexandria / IBM Plex Sans Arabic for Arabic, Inter for English.
- Direction: genuine RTL for Arabic, genuine LTR for English.
- Themes: both light and dark must be supported.
- No generic dashboard aesthetics.
- High contrast for critical medical information.
- Keyboard-friendly interactions preferred.

## Common Mistakes to Avoid
- Using colors outside the official palette.
- Hard-coding LTR spacing that breaks RTL.
- Creating one-off styles instead of tokens/components.
- Ignoring dark mode.
- Over-decorating (breaks Quiet Elegance).
- Low-contrast status indicators.

## Quality Checklist
- [ ] Matches Luxury Minimal identity
- [ ] Official palette used
- [ ] Arabic RTL correct
- [ ] English LTR correct
- [ ] Light theme considered
- [ ] Dark theme considered
- [ ] Tokens preferred over magic values
- [ ] No generic template look
- [ ] Clinically clear

## Acceptance Criteria
The output of this skill must be indistinguishable from work produced by a senior healthcare product designer working to the official Luxury Minimal standard, and must fully support Arabic-first bilingual use.

## Examples of Correct vs Incorrect Implementation
**Correct:** Using Champagne Gold only for subtle accents and primary actions, with Midnight Navy as the dominant color, generous but disciplined spacing, and perfect RTL mirroring.
**Incorrect:** Bright generic blue primary buttons, mixed font families, LTR-only padding, missing dark mode, or dense unlabeled tables that look like a free admin template.
