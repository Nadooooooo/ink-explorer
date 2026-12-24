# Ink Explorer — shared visual rules

## Direction actuelle — 18 novembre 2026

L'explorateur est un outil de lecture répété : la recherche, l'identité du relevé
et ses valeurs doivent se repérer avant la décoration. La
[charte officielle Ink](https://docs.inkonchain.com/work-with-ink/brand-kit)
définit une base noire et blanche, avec Ink Purple `#7132F5` en accent,
Ink Light `#9E70FF` et Ink Soft `#F2ECFF` en couleurs de soutien.

`src/polish.css`, après `redesign.css`, définit cette palette : page neutre,
cartes blanches ou anthracite, texte neutre et accent réservé aux actions,
liens, graphiques et états sélectionnés. La première métrique de l'accueil reste
un repère violet uni. Les détails, compteurs et panneaux ordinaires utilisent
leur surface neutre ; le fond de page n'a plus de dégradé violet.
Les couleurs fonctionnelles de succès, d'erreur et d'avertissement restent
distinctes de la palette de marque.

En clair, le texte violet utilise Ink Purple sur une surface claire. En sombre,
Ink Light assure la lisibilité des liens, alors que les actions pleines gardent
Ink Purple et du texte blanc. Ink Light n'est pas une couleur de petit texte
sur fond blanc. Les surfaces de soutien sombres sont une adaptation teintée,
pas un aplat Ink Soft clair sous du texte clair. Les contours des champs ont
leur propre token `--field-border`, séparé des bordures discrètes des données.

Les grilles, espacements, densités, rayons, géométrie du logo, routage et commandes
restent les mêmes. Les légendes compactes de blocs passent de 11 à 12 px,
conformément au plancher de lecture déjà retenu pour les métadonnées.

### Typographie et distribution

La charte Ink nomme Satoshi. Ce dépôt distribuable conserve Plus Jakarta Sans
pour l'interface, DM Mono pour les identifiants et les polices locales de
complément pour les écritures non latines. Il ne prétend donc pas reproduire
exactement la typographie officielle.

L'archive Satoshi récupérée depuis Fontshare le 18 novembre 2026 contient la
licence ITF FFL v2.0 du 17 août 2026. Sa section 01 autorise notamment
l'auto-hébergement pour les propres sites et applications du licencié ; sa
section 02 restreint la redistribution des fichiers de police, notamment via un
repository. Pour ce dépôt destiné à être partagé, aucun fichier Satoshi n'est
ajouté et aucun chargement distant Fontshare n'est imposé. Une installation
privée de cette police requiert que son opérateur obtienne sa propre copie et
respecte sa licence. Voir la
[licence officielle ITF FFL](https://www.fontshare.com/licenses/itf-ffl).

#### Option privée : Satoshi

L'exploitant qui possède sa propre copie officielle peut construire une version
privée avec la police de la charte :

```bash
INK_PRIVATE_FONT_DIR=/chemin/hors/du/depot/satoshi npm run build
```

Le dossier doit contenir `Satoshi-Variable.woff2` non modifié et se trouver hors
du dépôt ; sinon le build s'arrête. Sans cette variable, le build reste celui qui
se distribue, avec Plus Jakarta Sans, et ne contient aucune trace de Satoshi.
Ne publiez pas le `dist/` privé dans un dépôt ou une archive : la licence interdit
la redistribution. `test:style` reconnaît les deux piles de polices.

### Cascade et portée

Les tokens de base viennent de `src/styles.css`, puis `redesign.css` et
`polish.css` les précisent. `polish.css` est la couche de direction visuelle,
pas la dernière feuille chargée : `main.tsx` importe ensuite les règles de
ledger, détails, mobile, typographie tactile et autres composants.
Conserver cet ordre et vérifier les styles calculés sur le rendu compilé après
un changement de tokens. Ne pas déplacer les règles de géométrie ni multiplier
les nouvelles palettes dans les composants.

La [revue du 17 octobre](history/POLISH_2026-10-17.md) reste un historique de l'ancienne
présentation ; ses surfaces violettes et valeurs ne définissent plus la palette
courante.

## Référence des composants

The shared tokens originate in `src/styles.css`; `redesign.css` and the visual-direction `polish.css` layer refine them before the later component/responsive layers. Components keep their layout and purpose; the families below define their shared appearance.

| Family | Rules |
| --- | --- |
| Interface text, pool names, contracts and NFTs | `--font-ui`: Plus Jakarta Sans, falling back to Arial/sans-serif; Satoshi first in a private build |
| Thousands separator in French | `Ink Number Space`, a one-character font first in `--font-ui`: it only sets the width of U+202F, which the text fonts do not draw. Rebuild with `scripts/build-number-space.py` |
| Label followed by a value | `labelled(label)` from `src/label.ts` writes the colon: no-break space before it in French, none elsewhere |
| Percentage | `percent(number)` from `src/label.ts`: a narrow no-break space before the sign in French and Spanish only |
| Chart axis | Compact numbers in the page's language ("1.5M", "1,5 M"), never the "1.5E6" notation (`src/chart-scale.ts`) |
| Tab title of a record | Singular kind and identifier from `src/page-metadata.ts`, the same as in the server's document; the record's name comes first once known (`useDocumentName`): "USDC · Ink token 0x2D27… — Ink Explorer" |
| List with a single page | No page bar under the list |
| Page titles | 28 px desktop / 25 px phone, on the page's left edge; the home title, record headers and token or pool heroes have their own compact sizes |
| Separators | `--line`; `--ink` is for text only, never for a rule |
| Checkboxes and radios | 24 px, `accent-color: var(--purple)`, inside a 44 px label row |
| Identifiers, addresses, hashes, method names and code | `--font-mono`: DM Mono, falling back to monospace. Amounts, counts, dates, block numbers and known names use `--font-ui` with tabular figures |
| Small line above a title ("BLOCK", "NODE STORAGE") | `500 12px/1.5 --font-mono`, `.15em`, on every page and width; no added spacing in Arabic, Hindi and Bengali, whose letters join |
| Missing record, failed request | `src/ErrorState.tsx`: one component for a record that does not exist, a source that is down and a retry |
| Section whose only source, the index, is closed | `ErrorState` again, on a neutral surface with the unplugged icon: nothing is broken. The first such section of a page explains it, the next ones take one line (`compact`). One button per page, on the first section, asks for all of them. Drop the toolbar, counters and export of a list that cannot be shown |
| Recovery after a refusal | `src/recovery.ts`: the page reads again by itself after 5, 10, 20, 40, then 60 seconds. The message stays still until the answer comes; a missing record is read once |
| Token or collection without a logo | `src/TokenMark.tsx`: the first letter or digit of its name (else its symbol) in `--purple` on `--surface-muted`, 44 % of the mark; the coin icon only when neither has a letter |
| List read from our own node | `src/NodeScope.tsx`: one strip (`.node-scope`) above the list says how far back our node reads, with the number of blocks and the date taken from the answer. It is the only note for a recent window: no info button, no second wording |
| Column no row can fill | Not shown. A table never has a column that reads `N/A` on every row; the page says once, in its subtitle or its strip, what the list covers |
| Closed list with lists our node can read | `NodeLists` under the closed state names the lists that still work, as links |
| Tab whose only source, the index, is closed | The unplugged icon on the tab, with a title and a text for screen readers; in the phone's select the option says "not available now". Nothing is marked while the index answers |
| Record overview while the index is closed | The facts our node knows, one line that names what the index alone records, then a short preview of the latest token transfers our node holds (three on a token, five on an address) under a heading with the way to the full list. An empty preview says how many blocks were read |
| Method of a call | `src/MethodLabel.tsx` everywhere: the name from `src/method-names.ts` when the selector is known, else the four raw bytes in `.method-selector` with a hint that says what they are |
| Top bar controls | Network, language and theme have no box of their own in the top bar; the language picker is a field only in the phone drawer |
| Value still being read | `src/Reading.tsx`: a grey bar the height of the text (`PendingValue`). `N/A` is kept for a value that could not be read or does not exist; a page never goes through `N/A` while it loads |
| List still being read | Skeleton with the same number of rows and the same height as the final list, so nothing below it moves |
| Page or tab shipped as a separate file | `src/page-files.ts` loads the file before the page is shown. A spinner between two skeletons is a defect |
| Metric, contract, NFT and statistics cards | `--surface-card`, `--line`, `--radius-card`, `--shadow-card` |
| Data panels, details, tables and code areas | `--surface-panel`, `--line`, `--radius-panel`, `--shadow-panel` |
| Page, token and pool heroes | `--radius-hero`, neutral `--surface-panel` and `--line`; a local accent is reserved for a primary action or state |
| Address, transaction and block headers | `--radius-hero`, `--line`, calm `--surface-panel`, compact identity and status |
| Table headers and collapsible code sections | `--surface-header` |
| Search fields | `--surface-field`, `--field-border`, `--shadow-field`, `--radius-control` |
| Primary action | `--action-fill`, white text, `--radius-control`, `--shadow-action` |
| Secondary action | `--paper` background, `--line` border, `--surface-hover` on hover |
| Contextual link in a detail panel | Purple text, transparent background, light hover state |
| Tabs | `--surface-muted` container, `--radius-control` corners, `--radius-inset` inner elements |
| Source, input data and JSON | `--surface-code`, `--text-on-dark`, `--font-mono` |
| Status badges | `--radius-pill`, semantic success/error colour; light variant on dark backgrounds |
| Inline copy | 24 px desktop / 36 px phone button, no native border, `--radius-inset`, green confirmation |
| Error | `--surface-error`, `--border-error`, message and retry action |
| Cached index data | `--surface-warning`, `--border-warning`, `--text-warning`; dated status notice with a 44 px retry action, independent of local node health |
| Chart period | Native select inside its chart header; muted surface, purple text, 36 px desktop / 44 px touch target; independent state |
| Chart inspector | One local, bounded tooltip; date and value only, with ≈ for a partial last observation; dismiss on outside interaction, Escape, blur or scrolling |
| Usage bars | `src/usage.css`: four `--usage-*` colours in a fixed order (RPC, API, pages, other), checked for colour-blind readers on both surfaces; legend, tooltip and table always name them |
| Chart without data | Secondary surface, subtle border, preserved minimum height and state message |

## Sizes and interactions

- Heroes: 24 px radius on desktop, 20 px in compact layouts.
- Panels: 20 px radius on desktop, 18 px in compact layouts.
- Cards: 18 px radius on desktop, 16 px in compact layouts.
- Controls: 10 px radius; shared minimum height of 36 px, then 44 px up to 760 px viewport width. Inline data links use at least 32 px height on phones; copy controls use 36 × 36 px. These comfort targets are distinct from the WCAG 2.2 AA 24 px minimum and its exceptions.
- Folded blocks (`src/disclosures.css`) share one look: title in the link colour at 13 px, chevron at the end of the line, turned while open. The native triangle is never shown. A new `<details>` takes one of the classes listed there.
- Sections of a record page: tabs from 1180 px, one native picker below. 14 px of air above and under them, whatever the section holds (`src/details.css`). A block page keeps its two short tabs at every width.
- A closed source and a record that does not exist use the same message block: mark beside the title, message in the middle of its panel, neutral button.
- Without the index, a page drops the rows and cards nobody can fill instead of showing "N/A" in them, and shows what our node knows in their place.
- `src/touch-comfort.css` loads last: disclosure titles and table-toolbar actions are 44 px tall, transaction block links 32 px on phones, and data links 24 px on tablets. It pads links instead of changing their `display`, so truncation and wrapping survive.
- No text is smaller than 12 px, at any width.
- Cards of one row share the same padding. First or last cards must not keep a special one.
- A pool without its own contract has three figures and two tokens; the cards share the full row.
- Curves never animate their geometry, including with reduced motion (`src/chart-lifecycle.css`).
- Between 761 and 1179 px, four figures make two pairs, never three and one. Touch tablets show the token list as labelled cards, without the column header.
- An amount may wrap before its currency, never inside a number or a currency (`src/UsdValue.tsx`). A raw amount too long for its line wraps between two groups of digits (`src/GroupedAmount.tsx`).
- A figure and its Latin unit stay one left-to-right group in Arabic (`amountGroup`, `<bdi dir="ltr">`); a token, NFT or contract name sits in its own `<bdi>`. Byte and second symbols follow the language ("Ko", "КБ", "秒"), periods too ("30 j", "30 дн.").
- The copy button stands right after its value in every list, never at the far edge of the card.
- Lists: a table from 1200 px, cards below. Between 1200 and 1339 px the columns are narrower, so nothing scrolls sideways; a name that does not fit ends with an ellipsis. User operations fit a table without scrolling from 900 px. A transfer on a tablet puts its two parties beside it (two lines, not four).
- Both lists of the home page share one row height, so their cards end on the same line.
- An ERC-721 transfer shows no quantity; an ERC-1155 transfer shows `× N`.
- In Arabic, arrows and chevrons point along the reading direction (`src/placement.css`); charts and block ranges keep time running left to right.
- A method name uses the code font on every screen. An empty message inside a panel has no surface of its own.
- Home help buttons: a 44 px zone on touch screens and narrow windows, 32 px with a mouse from 761 px, so a figure below stays selectable.
- An icon-only button holds its icon in its middle. A card that hides its overflow never cuts a control.
- Hover, focus and pressed states use the same tokens. The only extra shade is `--action-hover` (#6026d2), the darker fill of the primary button.
- Inner elements: 8 px radius; statuses use pill shapes.
- Keyboard focus uses `--focus-color` with a 3 px outline. Compound fields also show a `focus-within` indicator.
- Disabled controls keep their background on hover, with 0.45 opacity and an explicit cursor.
- Copy actions show a checkmark and the accessible label “Copied” after completion.

Dark status cards, code areas, network illustrations and accent surfaces are functional variants. Keep their distinct appearance.

Ink Explorer’s Block Lens mark depicts an open angular lens around a block. The header, navigation drawer, footer and recovery pages use the same outlined signature, which reads “ink explorer” in both themes. The home link has a localized accessible name. Hero backgrounds use the standalone vector as decoration. [Product signature](../public/brand/block-lens/wordmark.svg) · [Product symbol](../public/brand/block-lens/symbol.svg)

The large link preview is a 1200 × 630 PNG. Its outlined name stays legible without downloading any fonts. Browser tabs use the vector symbol or the multi-size ICO. Installed shortcuts use the square violet artwork with room for circular masks. The manifest offers a lightweight [vector icon](../public/brand/block-lens/app-icon.svg) and 192 px and 512 px PNGs. To regenerate the share card, installation icons and favicon, run `node scripts/render-brand-assets.mjs` with Google Chrome and the project’s development dependencies installed. The profile and banner are the original Block Lens v3.2 exports for X. [Share card](../public/brand/block-lens/share.png) · [X profile](../public/brand/block-lens/x-profile.png) · [X banner](../public/brand/block-lens/x-banner.png)

## Entity information hierarchy

`src/details.css` follows the mobile rules with entity-specific layouts, including
their touch and narrow-screen variants. Address pages open on transactions.
The header shows the indexed ENS name or contract name, the full copyable address,
meaningful risk/verification status and internal navigation. Recognized
pools use their token pair as the title and retain their pool-detail destination
in Overview. Essential figures use three compact cards: ETH balance, transaction
count and token holdings.
Counts remain exact; balance provenance and disagreement/unavailable notices stay
visible. Missing holdings are not converted to zero.

Overview contains secondary facts. Accounts have no empty contract, proxy or
deployment fields. Contracts show supplied metadata and every valid implementation
with working destinations; unknown deployment fields are omitted without implying
a genesis deployment. Existing source/read/write sections remain available.

Block and transaction definitions use compact label/value rows. Desktop ledgers
have aligned column labels; narrow layouts preserve the existing stacked rows.
Method badges prefer the supplied call name over a generic transaction category.
Primary ledger data uses 14 px text and supporting metadata uses 12 px. Full hashes
wrap on narrow screens while keeping their copy action.

Run `npm run test:readability` for account/empty/proxy fixtures on both networks,
three browser engines, four widths and all ten locales. `test:space` also measures
how quickly real account and contract activity is reached.

## Preventing regressions

```bash
npm run test:style
```

The test compares computed styles in Chrome against the shared tokens on real routes, including detail pages, source code and NFTs. It covers hover, keyboard focus, selection, disabled controls, copy feedback and simulated network states. It rejects controls that have regained a native `inset` or `outset` border.
It repeats every page in the dark theme at 390 and 1440 px, and rejects any text, surface, border, gradient or curve outside the palette listed in `scripts/ink-palette.mjs`. Add a colour there only when it has a documented function.

`npm run test:mobile` checks every page on a touch screen, in light at four widths and in dark at 390 px: overflow, 44 px for main controls, 24 px for every target, 12 px text, 16 px fields, centred icons and controls cut by their card.

`node scripts/brand-mobile-audit.mjs` is the full matrix: three engines, ten sizes, both themes, four languages, both networks, WCAG 2.2 checks and screenshots. `AUDIT_PLAN=quick` keeps two sizes. `node scripts/brand-palette-report.mjs <results.jsonl>` then lists the colours outside the palette.

Playwright's Linux WebKit can report itself offline, which hides live values. Run its tests with `GIO_USE_NETWORK_MONITOR=base`.

For a focused check: `STYLE_WIDTHS=390,1440 npm run test:style`.

Add each new visual family to this document and to `scripts/style-consistency-test.mjs`. Reuse an existing family token before adding a page-specific colour, radius or shadow.

## Chart interactions

The home trend offers 7 and 30 days from the available overview history. Analytics charts each offer 7D, 30D, 90D, 6M and 1Y (in words of the page language outside English); 1Y uses weekly observations. Recent block utilization offers the latest 10, 25 or 50 indexed blocks rather than implying a historical time range that is unavailable.

Each chart owns its inspection state. A tap or hover never opens tooltips on other cards. Arrow keys, Home and End inspect points; Escape and blur clear the selection. Tooltips stay within the plot, and vertical touch scrolling remains available. Headline values remain stable while inspecting points.

Card requests are cancellable and have local loading, empty, failure and retry states. Transactions retain the `range` URL parameter. The data table and CSV use that chart’s period; independent card selections do not change the export. The daily account summary remains daily when a chart changes period.

Run `npm run test:charts` for deterministic range, isolation, touch, keyboard, request race, retry, empty and RTL checks. `CHART_BROWSERS=chromium,firefox,webkit` covers all three browser engines. These fixtures only run in the test browser; application data remains source-backed.

`npm run test:data-freshness` checks fallback warnings, recovery and navigation
in three engines on both networks at 320 px Arabic, 390 px French and 1440 px
English. It includes contrast/accessibility checks and screenshots. Rounded
nonzero amounts use an explicit bound instead of a zero; monetary rows retain
exact title values. Block fee columns describe L2 fees, not L1-inclusive totals.

## Mobile ergonomics

`src/mobile.css`, imported after the component styles, contains the shared mobile and coarse-pointer refinements. Keep those rules together so orientation and touch behaviour remain consistent across page families.

- Data text: 14 px; supporting labels: 12 px; explanatory prose: 14 px; inputs and native selectors: 16 px with a 44 px minimum height. These are project readability choices, not WCAG font-size requirements.
- Phone pool rows place the pair above the two labelled monetary values. Advanced filters collapse on narrow screens; their active status and reset action stay visible. URL-provided advanced filters open automatically.
- `SectionTabs` shows native section selection on narrow or touch screens and the original button group on desktop. All sections remain available, including contract source, read/write forms, NFT instances and transaction traces.
- A keyboard-opened header menu focuses its first destination. Escape restores the menu button; moving focus out dismisses the menu. Client-side navigation focuses the main region and scrolls immediately to the new page.
- Analytics tables preserve the date column during horizontal scrolling. Row dates are row headers, column names are column headers, and the labelled scroll region is keyboard-focusable. A visible hint explains horizontal scrolling.
- Keep viewport zoom enabled. Respect reduced motion. Focused form controls must remain reachable under the sticky header when the viewport becomes short.
- Keep the decorative atmosphere static on small or touch screens and NFT detail pages. Animated artwork remains intact; repeatedly repainting both it and the blurred decoration creates avoidable long tasks.

Run `BASE_URL=http://127.0.0.1:<preview-port> npm run test:mobile`. Use `MOBILE_BROWSERS=chromium,firefox,webkit` for all engines; `MOBILE_WIDTHS` and `MOBILE_OUTPUT` select the viewport matrix and evidence directory. Browser emulation does not replace testing a physical phone's software keyboard.
