# Hospital Design Skills Library — Index

**Location:** `.claude/skills/`

**Total Skills:** 54 specialized skills + orchestrator + design-review-workflow

**Design Identity:** macOS frosted glass (single authority: `hospital-macos-ui`)  
**Default Language:** Arabic (RTL) + full English (LTR) support  
**Themes:** Light + Dark mandatory

## How to Use
In Claude Code, simply describe what you need. The `healthcare-design-orchestrator` will select the right skills automatically.  
You can also ask for a specific skill by name.

Example prompts:
- “Design the patient profile page”
- “Make the cashier screen follow the luxury design system”
- “Review this dashboard for RTL and dark mode”
- “Create the executive dashboard widgets”

---

## GROUP A — Brand and Design System
| Skill | Specialization | When to use |
|-------|----------------|-------------|
| luxury-brand-identity | Premium brand identity and logo direction | Logo, brand voice, overall identity decisions |
| luxury-color-system | Professional color systems | Any color choice, palette application, contrast |
| premium-typography | Arabic and English typography | Font selection, sizes, weights, Arabic rendering |
| design-tokens | Centralized design tokens | Creating or updating CSS variables / tokens |
| premium-iconography | Icon selection and consistency | Choosing or reviewing icons |
| visual-consistency-audit | Visual consistency inspection | Checking if a screen matches the system |
| design-system-enforcement | Enforcing design system rules | When implementing or reviewing components |
| anti-generic-design | Avoiding generic dashboard designs | Preventing template look |

## GROUP B — Enterprise UI Design
| Skill | Specialization |
|-------|----------------|
| premium-dashboard | Executive dashboard design |
| enterprise-sidebar | Sidebar design |
| premium-navigation | Navigation systems |
| advanced-data-tables | Enterprise tables |
| premium-forms | Form design |
| modal-and-drawer-design | Modal and drawer interfaces |
| premium-cards | Card components |
| responsive-layouts | Responsive layout design |
| empty-state-design | Empty states |
| loading-state-design | Loading states |
| notification-ui-design | Notification interfaces |
| premium-search-ui | Search interfaces |

## GROUP C — Healthcare Interface Design
| Skill | Specialization |
|-------|----------------|
| hospital-ui-design | Healthcare visual design standards |
| patient-profile-ui | Patient profile presentation |
| doctor-profile-ui | Doctor profile presentation |
| appointment-calendar-ui | Appointment calendar design |
| medical-dashboard-widgets | Medical dashboard widgets |
| clinical-data-visualization | Clinical data visualization |
| medical-status-design | Medical status indicators |
| hospital-department-ui | Hospital department interfaces |
| medical-timeline-ui | Medical timeline presentation |
| healthcare-forms-ui | Medical form presentation |

## GROUP D — Internationalization and UX
| Skill | Specialization |
|-------|----------------|
| arabic-rtl-expert | Arabic RTL interfaces |
| english-ltr-expert | English LTR interfaces |
| bilingual-ui-translation | Arabic and English interface translations |
| arabic-typography-expert | Arabic text rendering |
| internationalization-audit | Bilingual experience verification |
| ux-usability-audit | Usability inspection |
| ux-navigation-audit | Navigation usability |
| accessibility-audit | Accessibility standards |

## GROUP E — Themes and Visual Details
| Skill | Specialization |
|-------|----------------|
| luxury-light-theme | Premium light theme |
| luxury-dark-theme | Premium dark theme |
| shadow-and-depth-system | Shadows and elevation |
| micro-interactions | Interface animations and interactions |
| spacing-and-layout-audit | Spacing and alignment |
| premium-visual-polish | Final visual refinement |

## GROUP F — Testing and Quality
| Skill | Specialization |
|-------|----------------|
| frontend-design-review | Frontend design review |
| component-reusability-audit | Component reuse inspection |
| css-quality-audit | CSS quality |
| frontend-performance-audit | Frontend performance |
| cross-browser-ui-audit | Browser compatibility |
| visual-regression-testing | Screenshot comparison and visual regression |
| screenshot-design-review | Visual screenshot analysis |
| design-reference-matcher | Matching implementation to design references |

## Special Workflows
- **healthcare-design-orchestrator** — Master coordinator (use for most design tasks)
- **design-review-workflow** — Structured 12-step design review process

---

All skills follow the macOS frosted-glass identity defined in `.claude/CLAUDE.md`. Where a skill and `hospital-macos-ui` disagree, `hospital-macos-ui` wins.
