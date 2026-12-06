# Hospital Management System — Claude Code Project Rules

## Project Identity
This is a **Specialized Hospital Management System** (نظام إدارة المستشفى التخصصي).

**Design Identity:** macOS frosted glass — translucent blurred cards over a soft blue wallpaper, bright 1px glass edges, translucent sidebar and toolbar, one blue accent. Full rules: `.claude/skills/hospital-macos-ui/SKILL.md` (it wins over any older skill that mentions Luxury Minimal or Sage & Champagne)

### Official Color Palette
- Accent: `#0A63D1` (dark theme text accent `#4DA3FF`)
- Window background: `#F5F5F7`, surface `#FFFFFF`
- Text: `#1D1D1F`, secondary `#636366`
- Border: `#E5E5EA`, strong border `#D2D2D7`
- Status: success `#1B6B34`, warning `#8A4B00`, danger `#A4161A`
- Tokens live in `apps/web/assets/css/tokens.css`; the macOS layer is `theme.css`

### Typography
- **Arabic (default):** system font stack with IBM Plex Sans Arabic
- **English:** system font stack (-apple-system, SF Pro)
- Arabic is the primary language. English is fully supported.
- Genuine RTL for Arabic, genuine LTR for English.
- Complete Light and Dark themes are mandatory.

### Design Principles
- macOS glass feel: 8px control radii, 16–18px glass panels, gradients only in the wallpaper and glass sheen, no emoji icons, no eyebrow labels
- Segmented controls, ⌘K search, translucent sidebar and toolbar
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
