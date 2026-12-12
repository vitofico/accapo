# ADR-0036. Review state and shared contracts

Status: Accepted

## Project review

A local project can own proposals even when there is no relay. The web review
surface takes its initial state from the active document and observes text
proposals, file proposals and run boundaries until project teardown. These reads
never arm Auto. Connected Auto still requires its own admission, eligibility,
serialization and final authorization checks. Closing a run changes the review
controls only.

The two proposal maps have independent sequence spaces. Manual review, scratch
compilation and Accept all merge the two ordered streams by creation time.
At equal times new publishers may supply the optional nonnegative safe integer
`runOrdinal`. Older records remain valid. This hint and `runId` carry no
authority, and neither replaces a signed sequence number. The same ordered
window drives review and action scope. Views page groups and large runs, mount up
to five expanded diffs per run and disable whole-run decisions for incomplete
batches. Manual and Auto in-app commits use the actual run identity when known.

Comment drafts retain their original file identity and anchors. Submit checks
permission and availability again. Deleting a file preserves existing quotes and
disables navigation until that same file returns.

## Package boundaries

Use `@galley/shared` for types, including the optional deployment configuration.
The server owns serialization and browser readers still validate capabilities
before using them. Persistence owns project patch semantics through
`@galley/persistence/project-patch`, a browser-safe leaf without Node imports.
Activity folding lives beside the persistence reader. Do not add domain rules to
the shared package.

The retained runtime exceptions are the wire constants and validators for
connector tokens and activity, capability room kinds, modes, IDs and active
state, sync-room project ID conversion, project path predicates, the compile
input discriminator and vector MIME, proxy header and default iteration limit.
They keep existing consumers on the same identifiers, protocol checks and
defaults without importing an adapter. New executable rules belong in the
owning package.

## Workbench outputs

Open **Dataset impact, public evidence and revision letters** in Document
workbench. The impact view compares each retained scalar with the current
selector. Related evidence and open reviews are found by overlapping live claim
ranges or matching linked quotations. Ambiguous prose needs manual relinking.
All refreshes continue through the existing scratch review.

For an evidence edition, choose the final PDF and explicitly approve each public
claim, quotation and source path. The default is empty. Unreviewed, stale,
missing, reserved or ambiguous material is ineligible. Only approved text,
locators, review state and digests enter the standalone HTML. Its local checker
compares PDF bytes. It makes no claim that the PDF reproduces the manuscript or
that the quoted source establishes a fact.

For a response letter, load two versions from History, choose their order and
preview completed responses. The letter omits comments, reviewer names and
excerpts by default. It uses exact Typst source matches, file positions and
source heading ordinals. Pages are best-effort estimates from local compilation
of each saved tree. A missing map, unavailable assets or a passage spanning
several pages produces no page number. Duplicate quotes remain unresolved.
An absent passage could be deleted or rewritten. Check the preview before
sharing. These two exports never change project content.
