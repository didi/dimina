# Project Context

When modifying or reviewing the framework, compiler, or native SDK, read the task-relevant sections of:

- docs/Experience-Review.md

This file contains project experience, architecture decisions, and common pitfalls. Pure documentation, formatting, and copy changes may skip it.

# Frontend UI Constraints

Core rule: if an element's only purpose is to show off a visual effect, remove it. Every transition, border, and line of copy must help the user understand state or complete an action.

1. **No decorative monospace eyebrows**: Do not put uppercase monospace indices or status tags (e.g. `01 // OVERVIEW · OPTIMAL`) above headings. If the heading is clear on its own, omit the eyebrow; reserve monospace identifiers for real serial numbers, versions, or terminal output.
2. **No internal context leakage**: Never expose internal tech stacks, framework names, or prompt constraints in user-facing UI copy. Write strictly from the user's task perspective.
3. **No fake telemetry or ambient status badges**: Do not place pulsing green dots, fake live indicators, or persistent status capsules on static views. Reserve status badges strictly for anomalies, errors, or interruptions; keep normal states quiet.
4. **No unmotivated gradients or glow**: Do not default to purple/blue gradients, glowing borders, or frosted glassmorphism (`backdrop-filter`). Establish hierarchy with solid surfaces and crisp contrast first.
5. **No card inception**: Avoid nesting rounded cards inside cards, decorative colored top strips, or boxing every section in identical bordered panels. Use whitespace, typography scale, and hairline dividers to separate sections, and keep the main workspace wide.
6. **No emoji as UI icons**: Never use emoji in menus, buttons, or list items. Use uniform single-stroke monochrome SVG icons (Lucide style).
7. **No marketing slop**: Avoid vague promotional slogans and redundant subtitles that repeat adjacent button labels. Use plain, direct verbs and state the action or state clearly.
8. **No over-corrected "refined AI" aesthetic**: Do not swing to the opposite extreme of warm off-white paper (`#FBF9F5`), high-contrast serifs, and terracotta accents on developer tools or workspaces. Match the real product medium—prioritize clarity, efficiency, and readability.
