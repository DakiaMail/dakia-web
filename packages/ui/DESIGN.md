# Dakia UI design direction

Every component in `@dakia/ui` must follow Linear's product-interface style. Mantine supplies interaction behavior and accessibility primitives; Dakia's shared tokens and component styles own the appearance. Migrate existing Dakia controls one component at a time.

## Official references

- [A calmer interface for a product in motion](https://linear.app/now/behind-the-latest-design-refresh), March 2026: let the active task dominate, reduce decorative icon treatments, keep navigation compact, and communicate structure with restrained separation. Its account of incremental rollout and shared theme tokens is relevant to this library.
- [How we redesigned the Linear UI](https://linear.app/now/how-we-redesigned-the-linear-ui), March 2024: evaluate hierarchy, appearance and environment together. Check label/icon alignment and both themes in real workflows. Treat complete reference screens as a visual benchmark while refining components.
- [Linear Method: Principles & Practices](https://linear.app/method/introduction): purpose-built workflows, clear language and small, concrete changes. This is product philosophy rather than a component specification.
- [Linear Brand Guidelines](https://linear.app/brand): brand identity guidance, not an application component manual. Retain Dakia's identity and assets.

These sources describe principles and selected design decisions. The research did not locate a complete official public component specification or downloadable token library. Do not present third-party reconstructions as Linear's official design system.

## Live application observations

Reviewed the authenticated Chrome application on November 10, 2026: issue-list toolbar, filter menu, navigation, search view and agent composer. No workspace records were edited.

The observed interface uses subdued navigation, restrained accent color, compact controls, quiet surfaces and consistent icon/label spacing. The filter menu keeps icons, labels, submenu indicators and shortcut hints aligned. Escape dismisses that menu and returns focus to its trigger.

One observed desktop toolbar control, New issue, uses Inter Variable at 12px/500, a 28px visual height and pill geometry. This is evidence for that control in that context, not a universal button token. Dakia's mail commands retain the requested regular 400 weight. Preserve readable text, visible focus and larger touch targets even where the reference uses denser desktop controls.

## Component rules

- Capture the corresponding live Linear component before designing or migrating its Dakia counterpart. Compare complete context and states, rather than relying on a generic purple-and-dark aesthetic.
- Centralize typography, geometry, colors, focus and motion in shared tokens. Avoid app-specific styling that changes one action's emphasis accidentally.
- Buttons have three emphasis levels: primary, secondary and tertiary/ghost. Use primary for the main decision, secondary for supporting decisions, and ghost for routine toolbar actions. Destructive tone is independent of emphasis.
- Keep icons optically aligned, labels readable, shortcut hints subordinate and geometry consistent between siblings. Preserve shortcut and hint preferences.
- Specify default, hover, pressed, focus-visible, disabled and loading states. Keep transitions restrained, honor reduced motion and reserve dimensions through loading or confirmation changes.
- Use neutral surfaces and subtle separators. Do not soften boundaries or text past the point where actions, focus or content become hard to distinguish.
- Verify every migrated component in Chrome in light/dark themes and narrow/short layouts. Exercise keyboard access, popover/dialog focus and restoration, and persistence where relevant. Inspect screenshots as well as assertions.

Apply this direction as each Dakia workflow or library component changes.

## Implemented foundation

Shared controls use IBM Plex Sans at 13px/500, 28px desktop geometry and 44px touch targets. Use the shared 6px control radius for labeled buttons, tabs, category filters, navigation rows, menu entries and fields. Adding an icon before a label preserves those corners. Standalone icon buttons such as Compose and Mailbox settings use the circular icon-button radius. Button priority changes the fill and elevation. Mail commands keep 400 weight and use 14px muted icons. Compact screens and coarse pointers get 44px targets. Primary, secondary and ghost controls each have explicit hover and pressed surfaces; loading retains geometry and contrast. The date-time panel, toast and action menu share neutral surfaces, a 10px panel radius and restrained elevation. These are Dakia's adaptations of the observed Linear language, not claimed copies of unpublished Linear tokens.

Library surface, border, primary, secondary, ghost and focus colors live in `tokens.css`, with separate dark values. Use `--ui-button-primary-bg`, `--ui-button-primary-hover`, `--ui-button-primary-pressed`, `--ui-button-primary-text` and `--ui-focus-color` for control theme changes. Keep the rest of the app's legacy palette independent during gradual migration.

## Mail workflows

Linear is Dakia’s UI reference. Its issue toolbar keeps everyday commands compact and puts secondary display choices in a labeled popover. Apply that hierarchy to mail, retain Dakia’s touch targets, and use the shared controls before adding local CSS.

- Use `Toast` for errors and recovery actions, and `Disclosure` for optional settings or diagnostics. Keep loading feedback beside the content it describes. Include a working example in the gallery when introducing a shared interaction.
- Give an operation one visible home. Put address errors beside the field, list progress at the end of the list, recovery beside the affected message or account, and session-wide problems in the app shell.
- Distinguish checking, known empty, unavailable, failed, and stale with usable content. A failed read cannot establish that an account is disconnected or a feature is disabled.
- A selection count names the exact set the next command affects. Freeze targets before acting. Show one status through discovery and restore the original selection on cancel or failure.
- Keep routine background work quiet. Announce meaningful transitions once. Keep retry and cancel controls outside live text. Preserve focus, layout, readable contrast and controls at touch sizes.
- Distinguish draft persistence, submission, confirmed delivery, partial failure and unknown delivery. Preserve authored text and previously loaded mail. Reconcile uncertain writes before repeating them.
- Lead settings with accounts and everyday preferences. Disclose storage, integration instructions and diagnostic details in context. Present consequential warnings at the decision they affect.
- Verify slow final pages, cancellation, partial mailbox failure, stale data and lost acknowledgments with fictional mail. Inspect the whole journey in regular Chrome at desktop and phone sizes in light and dark. Exercise keyboard focus, recovery and persistence.

## Mail layout

Use the available pane width to lay out inbox rows. At 600px and above, align sender, subject and snippet, account, and date in columns. Stack the information on narrower panes. Use 13px subjects, 12px snippets, and 11px tabular dates. Keep unread dots and the stronger unread weight visible in both layouts.

Align the desktop search bar and reader message actions at 44px with a 16px gutter. Place the filter icon inside search and the circular Compose button beside it. Show Back when the reader replaces the list. Place secondary commands in a 40px row and retain 44px touch targets on phones. In conversations, give the subject the strongest typographic emphasis and align the message frame with the subject. Use one 12px desktop gutter and keep the thread toggle’s indent local to the sender row. Cap the desktop message list at 520px so extra width goes to the reader. In compose, align address fields on a fixed label column and keep the formatting tools visually quieter than Send.

Float bulk commands inside the list pane. Selecting, expanding to all matches, or clearing must preserve the list position. Keep the final row reachable above the palette. Label the settings destination “Settings” and pair it with the gear icon.

## Responsive sizing reference

Measured in the signed-in Linear web app in Chrome on December 9, 2026. Values are CSS pixels. List measurements come from My issues and content measurements from an issue detail. Phone and tablet measurements use viewport resizing in desktop Chrome.

| Linear component | 1440 × 900 | 1024 × 768 | 768 × 1024 | 390 × 844 |
| --- | --- | --- | --- | --- |
| Display toolbar height | 44 | 44 | 44 | 44 |
| Display button | 28 × 28 | 28 × 28 | 28 × 28 | 28 × 28 |
| Assigned tab width × height, label size | 75 × 28, 12 | 75 × 28, 12 | 75 × 28, 12 | 75 × 28, 12 |
| Issue row height, label size | 44, 13 | 44, 13 | 44, 13 | 44, 13 |
| Sidebar link width × height, label size | 220 × 28, 13 | 220 × 28, 13 | Offscreen | Offscreen |
| Issue toolbar copy button, glyph | 28 × 28, 14 | 28 × 28, 14 | 28 × 28, 14 | 28 × 28, 14 |
| Description font size / line height | 15 / 24 | 15 / 24 | 15 / 24 | 15 / 24 |
| Issue title font size | 24 | 24 | 24 | 24 |

Use the shared control height and command icon size for compact desktop commands. Keep 44px touch targets on small screens and coarse pointers. Columnar mail rows can use the 44px list rhythm. Stacked rows need space for sender, subject and preview. Preserve the smaller mail subject in the reader and the sender’s typography inside HTML messages.

Text fields use a single neutral focus line at the field edge. In composed controls such as search and address rows, show focus on the containing border or divider. Keep a visible keyboard indicator in both themes and system high-contrast mode.

## Elevation

Choose elevation according to the job of the surface. In Linear’s sidebar, Create new issue has a filled surface, a fine edge and a short shadow. The adjacent Search command is transparent and flat.

| Surface | Dakia treatment | Examples |
| --- | --- | --- |
| Primary action | Filled background and upper-edge highlight with a short outer shadow, using `--ui-control-shadow`. Drop the shadow while pressed or disabled. | Compose, Send, Connect account |
| Supporting action | Flat, with a quiet border when a standalone button needs a boundary. Use hover and keyboard focus to show interaction. | Refresh, reader commands, formatting tools |
| Text entry | Give a standalone field one shallow inset with `--ui-field-shadow`. Let the containing field own the depth. | Inbox search, account setup inputs |
| Embedded control | Keep child controls and row-style inputs flat. | Filter and clear inside search, To and Subject in Compose |
| Floating surface | Use `--ui-panel-shadow` on the container with a surface border. Keep its menu items flat. | Dropdowns, suggestions, dialogs, floating bulk actions |

Keep lists and navigation rows flat. Use selection styling for the current item, the focus indicator for keyboard position, and error styling for validation. Use the same semantic tokens in both themes. A press changes the surface without moving it.

## Icons

Use the shared icons from `@dakia/ui/icons`. Prefer Octicons’ 16px drawings. For missing mail symbols, draw on the same small grid with a single silhouette and minimal interior detail. Compose uses an open writing surface and one pen stroke. Send uses a paper plane, Drafts a folded note. Check at 14px in an actual toolbar before choosing an icon. Keep icon-only controls named, touch targets independent of glyph size, and filled stars reserved for starred messages.

## Reading contrast

Use the primary ink for subjects and labels, prose ink for sustained reading, and secondary ink for metadata. Pair the foreground with its actual surface, including selected rows. Target at least 7:1 for prose and 4.5:1 for ordinary secondary text. Honor the system’s increased-contrast preference. In the isolated message frame, apply these colors to plain text and unstyled HTML together with their background. Retain the sender’s presentation for styled mail.

Linear’s light issue view uses darker titles and slightly softer paragraphs with 15px type on a 24px line. Dakia uses a similar hierarchy with 16px reader prose and 1.6 line height. The palette is a design choice. Proofreading studies favor positive polarity, and WCAG sets minimum contrast for legibility. [Proofreading study](https://pubmed.ncbi.nlm.nih.gov/17510822/) · [WCAG contrast](https://www.w3.org/TR/WCAG22/#contrast-minimum) · [Linear’s theme design](https://linear.app/now/how-we-redesigned-the-linear-ui)

## Dropdowns

Use `DropdownMenu` for commands and a single-value select for form choices. The shared select stylesheet styles the open picker as well as the closed field. Both use the same surface, shadow, corners, option spacing, and focus colors. Keep listbox behavior for editable search suggestions. Standalone HTML pages include the same select stylesheet. Review the **open** popup in light and dark themes and at touch widths. Exercise arrow navigation, selection, and Escape inside the enclosing dialog.

## Shared measurements and colors

Set the six-digit hex value of `--dakia-brand` in `src/brand.css` to change the brand. Accent shades and reader links derive from it. Vite recolors the master mark for browser, notification, and install icons on startup, during development, and at build time. Check button text and link contrast in both themes when choosing a new color.

Define reusable sizes, spacing, typography, and colors in `src/tokens.css`. Use the shared Button and IconButton primary variant for prominent actions such as Compose and Send. Their fill, text, hover, and pressed colors are a single family in both themes. Use the accent ink for links and selection.

Command menus, filter choosers, and select options share row height, inset, radius, and icon size. Standard menus are 240px wide. Rows start at 28px on desktop and expand to at least 44px on narrow screens and coarse pointers. Keep the options scrollable when the viewport is short. Use spacing tokens for layout gaps and margins. Keep content-specific constraints such as calendar grid tracks local to their layout.

Use the shared Button for labeled commands and IconButton for icon-only commands, including dialog dismissal. A settings section or dialog may lay out its actions, but the variant owns their padding, fill, border, and interaction states. Keep form submit types explicit. Size an icon or provider logo to fit its control. For controls that need native semantics, such as a file input, use the same action target and ghost colors as the neighboring toolbar buttons. Compare equivalent controls in their real screens in both themes and at a touch width.

Settings uses one left edge for section headings, descriptions, and rows. Put each top-level settings section directly inside the settings content column so it inherits the shared spacing and divider. Align account actions alongside their account on wide screens and allow them to wrap on narrow screens.

Use the neutral navigation selection background and primary text for the current mailbox, account, settings destination, inbox tab, and automated category. Use the same selection treatment in each theme and preserve a separate visible keyboard focus indicator.
