# Starting and reviewing a document

Phone users can open Menu and choose Practice. Dismissing its invitation leaves Practice the writing loop available under Help. Both practice and Learn Typst offline compile disposable documents locally. They never invoke an agent. Find Learn Typst offline under Help in the command palette. With a fresh source map it recognizes common heading, table, reference and equation lines at the cursor. Otherwise it offers editable examples. Only a successful preview can be inserted. Insert adds a block after the captured cursor line in a single undo step. A concurrent change cancels insertion. Cancel never changes the source. Initial offline use requires the bundled compiler and fonts to be available.

## Counts and languages

The proof keeps zoom below the page, with page navigation for multi-page documents. Open **Count options** to choose the active source, selection or rendered project. Counting defaults to whitespace-separated words and Unicode code points. Language-aware estimate uses the browser's word and grapheme segmenters when available. It counts word-like segments and user-perceived characters. The result depends on the browser and locale. Without segmentation support, whitespace and code points remain available. Neither method changes source offsets, editing, search, or submission constraints. Rendered totals are based on extractable proof text, which may omit outlined glyphs and formulas. Stale proofs have an explicit warning.

Primary project, template, editor and PDF export controls respond to the browser's preferred Italian or English language. Untranslated controls and unsupported languages fall back to English. Source and compiler diagnostics remain untouched. Project sorting uses the browser's alphabet, with the project ID breaking ties. Filter matching normalizes Unicode before case conversion. Exact tags, paths and stored titles remain unchanged. Reader passages determine their own direction. An unambiguous literal language in a top-level Typst text setting supplies the reader's language when a fresh map exists.

## Recovery

Move to trash is the same recoverable state as Archive in previous releases. Trash lists those existing projects. Restore returns a project to the active list. Permanent deletion opens on Cancel. Check the server option only when removal of the remote copy and shared access is intended. A local backup test checks a temporary snapshot of the current project. Use Export to download an actual recovery file.

## Find a project and resume work

Use **Commands** (⌘K or Ctrl+K) to open a project or run a command. Press
`/` to focus project search. Search matches names and local tags. Server-only
projects appear in the same list and can be found by name before you restore
them. A tag or date filter excludes projects without that information.
**Passages** searches eligible saved text after a separate opt-in.

**Continue working** shows the last three active projects opened in this
browser. Collapse it to focus on the list. If you enabled **Remember my cursor
when leaving** in the editor, Resume writing uses the saved position. Otherwise
the project opens normally. The sidebar’s **Recent** view holds up to 30 visits.
Use the menu at the top left on a phone.

Pin frequently used documents. Use **Add to collection** or drag a project
onto a collection. A project can appear in several collections. Removing a
collection leaves its documents intact. Pins, collections, recent visits and
layout preferences stay in this browser under the current account or local
profile. The current filters and sort order return in the same tab. Save a
view to reuse a combination of filters.

## Project commands

**New project** starts a blank document. Its arrow also offers templates,
import, duplication and an AI-assisted outline. Private templates are in the
template picker. From the project menu, duplicate the saved source and assets
as an independent browser-only project, review a private template, inspect
local version history, or open sharing controls. Opening Share creates no link.
Access depends on the project and your role.

Use **Select**, long-press a project on a touch screen, or focus a row and
press Space. Shift-click extends the selection. Tag, file, export or move
selected projects to Trash. Escape clears selection. Use **Undo move to trash**
to recover the most recent batch, or open **Trash** and choose Restore.
**Storage & recovery** includes recovery from previous browser profiles.
Import a single project backup directly. For a bulk backup, unpack the
download first and import individual TAR files from the projects folder.

## Optional AI assistance

Choose **Describe a project** to preview an outline, or **Summarize & organize**
to review suggestions for a personal project. Both require a configured text
model. Check the destination and edit the brief or saved excerpt before sending
it. The excerpt starts with the main file and is limited to 6,000 characters.
Device-only projects are excluded. Review the proposed document or select tags
and a collection before accepting. A summary is for review only. No project is
filed automatically.

## Workspace layout

On screens narrower than 820 CSS pixels, long source lines wrap automatically until you choose a wrapping preference in Settings. Changing font size alone leaves automatic wrapping enabled. Desktop split view gives writing about two fifths of the available space. Drag the divider to adjust it. When space is tight, opening Agent closes unpinned Contents. Reopening Contents temporarily overlays the workspace. Pinned Contents stays docked.

On phones, **Views** groups project sorting, list and gallery layouts, and saved views. Choose **Select** to reveal **Select all**. Template cards show the first page of the bundled examples. **Preview** compiles your personalized version locally. During phone review, a mapped change includes a source excerpt above the proof. Use **Source diff** for the complete comparison.
