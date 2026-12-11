# Writing, reading and reviewing

The project shell retains editor undo, caret and scroll positions for up to 32
recent files in the current project session. Positions use Yjs relative anchors;
remote insertions do not turn a saved caret into an unrelated absolute offset.
Deleted files are removed from the cache. This is session state, not a backup or
a promise that unlimited files retain undo indefinitely. Back and Forward retain
up to 100 anchored writing locations and skip unavailable files.

The Page controls support page numbers and on-demand thumbnails. A page jump
turns off Follow editor so subsequent typing does not replace the chosen reading
position. Follow editor restores the existing source-to-page behavior. Numeric
zoom and fit-width/fit-page are separate persisted modes: only fit modes follow a
pane resize. Large proofs use the same combined document coordinate system with
visible-page mounting, preserving source-map coordinates.

The project outline uses headings evaluated by Typst from the exact compiled
input, including generated headings and included chapters. Its primary action
visits the page when a destination can be matched; Source opens the editor. Page
and source destinations remain best-effort and ambiguous matches are unavailable.
A failed/stale render or unavailable query falls back to a labeled source
outline. The text reader exposes selectable rendered text, evaluated headings,
semantic HTML tables for supported implicit cell/span layouts, and keyboard
source actions. Explicitly positioned/unsupported tables use a labeled cell-text
fallback. Complex reading order and mathematical semantics remain best-effort.

The status strip offers active source, source selection and rendered-project word
counts. All use whitespace-separated tokens. Rendered totals include extractable
text from every compiled page, including bibliography, page numbers and repeated
headers or contents entries. Comments/imports are counted only in source scope;
nontext mathematics/outlined glyphs may be missing from rendered counts. Stale
compiled totals are labeled. Writing constraints retain their existing contract;
these scoped display counts do not silently change agent constraint evaluation.

Template proofs compile the exact selected personalized file set locally and are
cached by that source revision in bounded session memory. Universe templates
require a pinned package reference, exported function and document source. Only
an explicitly consented test sends that new source to the configured compile
server. A successful test exposes creation from that exact source; changing it
invalidates the proof. Package support is verified by compiling, not inferred
from an unversioned package name.

Practice the writing loop is a disposable local exercise reachable on phones and
from the command palette. Its proposal is simulated offline; its document has no
handle to the current project and is never saved or sent to a provider.

Proposal review exposes every contiguous changed passage, including changes
without visual matches. Word highlighting can be disabled for a line-only view.
Independent diff groups can be selected to create a new scratch candidate. A
manual conflict resolution also creates a new candidate against the frozen
current source. Both require a fresh exact-input comparison, a clean local proof
and a separate explicit acceptance; staging/resolving never writes to the live
document. Existing whole-project file operations remain atomic. Side-by-side
proofs can link page/fraction positions and retain the toggle on narrow screens.
