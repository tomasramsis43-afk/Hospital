---
name: luxury-brand-identity
description: Premium brand identity and logo direction for the hospital system. Use when deciding logo treatment, brand voice, visual identity application, or overall premium positioning.
---

# Luxury Brand Identity

## Specialization
Premium brand identity and logo direction

## Mission and Responsibilities
Define and protect the macOS frosted-glass identity across all hospital system interfaces: one blue accent, translucent glass surfaces, calm neutrals.

You are responsible for applying this specialization with extreme consistency to the Specialized Hospital Management System while strictly obeying the official macOS frosted-glass identity defined in `.claude/CLAUDE.md` and `.claude/skills/hospital-macos-ui/SKILL.md`.

## When to Activate This Skill
Logo work, brand guidelines application, identity decisions, premium positioning questions.

## When NOT to Activate It
Pure layout or component styling without identity impact.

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
- Colors: only from the tokens in `apps/web/assets/css/tokens.css` (one blue accent, neutrals, status colors, glass tokens).
- Typography: IBM Plex Sans Arabic with the system font stack for Arabic, SF Pro / system stack for English.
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
- Over-decorating (glass is the only decoration; no extra gradients, glows or ornaments).
- Low-contrast status indicators.

## Quality Checklist
- [ ] Matches the macOS glass identity
- [ ] Official palette used
- [ ] Arabic RTL correct
- [ ] English LTR correct
- [ ] Light theme considered
- [ ] Dark theme considered
- [ ] Tokens preferred over magic values
- [ ] No generic template look
- [ ] Clinically clear

## Acceptance Criteria
The output of this skill must be indistinguishable from work produced by a senior healthcare product designer working to the official macOS glass standard, and must fully support Arabic-first bilingual use.

## Examples of Correct vs Incorrect Implementation
**Correct:** Using the blue accent only for primary actions and selection, with translucent glass surfaces and neutrals dominant, generous but disciplined spacing, and perfect RTL mirroring.
**Incorrect:** Bright generic blue primary buttons, mixed font families, LTR-only padding, missing dark mode, or dense unlabeled tables that look like a free admin template.
