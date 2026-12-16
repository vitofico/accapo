# Starting and reviewing a document

Phone users can open Menu and choose Practice. Dismissing its invitation leaves Practice the writing loop available under Help. Both practice and Learn Typst offline compile disposable documents locally. They never invoke an agent. Find Learn Typst offline under Help in the command palette. With a fresh source map it recognizes common heading, table, reference and equation lines at the cursor. Otherwise it offers editable examples. Only a successful preview can be inserted. Insert adds a block after the captured cursor line in a single undo step. A concurrent change cancels insertion. Cancel never changes the source. Initial offline use requires the bundled compiler and fonts to be available.

## Counts and languages

Count method in Page defaults to whitespace-separated words and Unicode code points. Language-aware estimate uses the browser's word and grapheme segmenters when available. It counts word-like segments and user-perceived characters. The result depends on the browser and locale. Without segmentation support, whitespace and code points remain available. Neither method changes source offsets, editing, search, or submission constraints. Rendered totals are based on extractable proof text, which may omit outlined glyphs and formulas. Stale proofs have an explicit warning.

Primary project, template, editor and PDF export controls respond to the browser's preferred Italian or English language. Untranslated controls and unsupported languages fall back to English. Source and compiler diagnostics remain untouched. Project sorting uses the browser's alphabet, with the project ID breaking ties. Filter matching normalizes Unicode before case conversion. Exact tags, paths and stored titles remain unchanged. Reader passages determine their own direction. An unambiguous literal language in a top-level Typst text setting supplies the reader's language when a fresh map exists.

## Recovery

Move to trash is the same recoverable state as Archive in previous releases. Show trash includes those existing projects. Restore returns a project to the active list. Permanent deletion opens on Cancel. Check the server option only when removal of the remote copy and shared access is intended. A local backup test checks a temporary snapshot of the current project. Use Export to download an actual recovery file.
