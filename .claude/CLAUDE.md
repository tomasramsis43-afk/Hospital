# Hospital Management System — Claude Code Project Rules

## Project Identity
This is a **Specialized Hospital Management System** (نظام إدارة المستشفى التخصصي).

**Design Identity:** Luxury Minimal — Quiet Elegance

### Official Color Palette
- Midnight Navy: `#17263C`
- Deep Navy: `#223650`
- Warm Pearl: `#F7F6F2`
- Pure White: `#FFFFFF`
- Champagne Gold: `#B79A70`
- Soft Sage: `#8FA99A`
- Muted Blue: `#7894B2`
- Graphite: `#333B46`
- Soft Gray: `#E9E8E3`

### Typography
- **Arabic (default):** Alexandria or IBM Plex Sans Arabic
- **English:** Inter
- Arabic is the primary language. English is fully supported.
- Genuine RTL for Arabic, genuine LTR for English.
- Complete Light and Dark themes are mandatory.

### Design Principles
- Luxury Minimal — Quiet Elegance
- Premium international healthcare enterprise look
- No generic dashboard aesthetics
- High visual consistency
- Accessibility (WCAG) required
- Component reuse preferred over one-off styles
- Keyboard-first where possible (hospital workflows)

### Architecture Boundaries (Do Not Cross)
- Frontend design skills only affect UI, CSS, layout, components, themes, i18n presentation.
- Do **not** change business logic, APIs, database schemas, authentication, hospital workflows, or backend code unless explicitly requested in a separate task.
- Preserve all existing application code.

### Language & Direction Rules
- Default language: Arabic
- Every screen must support both Arabic (RTL) and English (LTR)
- Layout, spacing, icons, and text alignment must flip correctly with direction
- Never hard-code LTR assumptions

### Theme Rules
- Both Light and Dark themes must be fully designed and functional
- Colors must come from the official palette or derived tokens
- Shadows, elevation, and depth follow the shadow-and-depth system

### Skill Usage
When designing or reviewing any UI, prefer the specialized skills under `.claude/skills/`.
Use `healthcare-design-orchestrator` for complex multi-skill tasks.
Use `design-review-workflow` for structured design reviews.

### Quality Bar
Every UI deliverable must look like a premium international healthcare product, not a generic admin template.
