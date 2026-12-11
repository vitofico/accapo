# Editing & Diff

> The search/replace edit contract, scratch-copy isolation, how the reviewable
> diff is produced, and how Accept handles conflicts.

## Why search/replace blocks (not line numbers, not full rewrites)

The agent edits via **search/replace blocks** (Aider / Claude Code style): a
unique `search` string and its `replace` string. Compared to the alternatives:

- **vs. line numbers:** line numbers drift the moment anything above changes, and
  degrade catastrophically once concurrent editing exists (they silently point at
  the wrong place). Search/replace **fails safe** — a stale block simply doesn't
  match.
- **vs. full-file rewrites:** rewrites are token-expensive, destroy unrelated
  formatting, and make diffs unreadable.

Its failure modes are real and are handled as first-class, structured results —
see below. (ADR:
[`decisions/ADR-0003-search-replace-edits.md`](decisions/ADR-0003-search-replace-edits.md).)

## The apply contract

`applyEdits(source, blocks) → ApplyResult` (in `@galley/agent`, types in
`@galley/shared/edits.ts`). Rules, **enforced**, not merely documented:

1. **Normalize line endings** to `\n` before matching.
2. Each block's `search` must match **exactly once** in the current running
   source.
   - 0 matches → `no_match`.
   - >1 matches → `multiple_matches` (with `matchCount`). The model must
     disambiguate by including more surrounding context in `search`.
3. **Sequential application.** Blocks apply in order against the running source;
   an earlier block's replacement is visible to a later block's search. A later
   `search` **may** include text a previous block inserted, as long as it also
   anchors on surrounding text.
4. **No overlap.** A block whose match lies **entirely within** text a previous
   block in the same batch just inserted — i.e. re-editing your own insertion
   with no anchor to original surrounding text — fails with `overlap`. (A match
   that merely *includes* a prior replacement while also covering original text
   is fine, per rule 3.)
5. **All-or-nothing per call.** If any block fails, the call returns
   `ok: false` with the list of `EditFailure`s and **does not partially mutate**
   the scratch. The agent loop feeds those failures back to the model to retry.

Failures are **structured data returned to the model**, never thrown — the model
is expected to read them and produce corrected blocks.

## Scratch-copy isolation

- An agent run operates on a **scratch string** seeded from a `DocumentSnapshot`
  taken at run start: `{ source, revision, hash }`.
- The scratch lives entirely inside the run. The live document is untouched while
  the agent works.
- **Concurrent typing is safe by construction:** the user can keep editing the
  live document during a run; nothing the run does can reach live state. The cost
  is that the run's base may be stale by the time it finishes — handled at Accept.

## Producing the reviewable diff

In Ask mode, a held in-app proposal adds **Review changes** to the workspace.
Opening it captures the live project, including its main file and resolved
assets. Current shows that input. Proposed substitutes the result of resolving
the agent’s edits against the captured target file. A dedicated local worker
renders both snapshots. Review opens at the first edit when a literal passage
can be located uniquely in the frozen source and rendered pages. Switching
versions locates the corresponding passage in each layout. For a pure insertion
or deletion, the opposite version can show adjacent unchanged text. Ambiguous
text, layout-only changes, and unavailable previews lead with the file, line,
and source diff. The diff shows nearby context and lets you expand unchanged
lines. A compile failure still allows source review when the edits resolve.

**Accept changes** rechecks the target and the exact reviewed inputs before
applying the resolved source. Changes to the project or its assets require a
refreshed comparison. Conflicting edits keep Accept disabled and allow the user
to refine or reject the proposal. Closing the view keeps the pending proposal in
its Agent conversation. The source diff is a view of the planned result.

## Accept: conflict-aware application

The user may have typed during the run, so the live document may no longer equal
`baseSource`. On **Accept**:

```
if liveHash == baseHash:
    # fast path — nothing changed underneath
    apply final scratch source directly
else:
    # the user edited during the run — re-apply the blocks to CURRENT source
    result = applyEdits(liveSource, runBlocks)
    if result.ok:
        apply result.source
    else:
        surface a CONFLICT: show which blocks no longer match uniquely;
        let the user re-run the agent or resolve manually.
        NEVER apply blindly.
```

- `stale_base` is the `EditFailure` reason used when re-application can't proceed.
- Conflict handling at Accept is load-bearing even for a single user, because
  typing during a run is normal.

## Reject

Discard the scratch and the accumulated blocks. The live document is, by
construction, already untouched — Reject is just dropping the run state and
clearing the diff UI.

## Under collaboration

With CRDT/Yjs editing (see
[`server-and-collaboration.md`](server-and-collaboration.md)), a diff can be
stale by the time it's accepted because *another* peer edited too. The same
design holds: accepted agent edits are applied as an author-tagged CRDT
transaction (`applyAgentEdits` in `packages/collab`) with identical semantics —
each block must match exactly once in the *current* shared document,
application is all-or-nothing, and a block that no longer matches uniquely is a
surfaced conflict, never silent corruption. The agent is just another CRDT
peer.

In-app runs retain successful `propose_edit` batches in `editBatches`. Conflict
replay stages each original batch in order and commits only when every batch
succeeds. This preserves the within-call overlap rule while allowing a later
self-correction call to revise an earlier insertion. The flattened batch payload
must exactly match the run's blocks. External proposals without batch metadata
retain the existing single-batch validation contract.

Foreground and background proposal acceptance now call the same mutation
primitives in `@galley/agent-apply`. Those primitives return structured outcomes,
recheck permissions/verdicts and re-plan after asynchronous byte verification,
apply agent attribution, record the verdict, and grant asset servability only
after acceptance. React owns double-click prevention and presentation. Both
foreground and background automatic acceptance use `runAgentApply` for signature,
audit, checkpoint, fresh consent/role/pending checks, lock and volume ordering;
their separate consent stores and human actions remain separate.

## Scoped project replacement

Search and Replace use one literal match list over the visible text files.
Optional filters cover case, Unicode word boundaries, path fragments and file
extensions. The review shows removed and inserted text. Unchecked matches are
excluded from the batch. Results remain capped, and the panel reports the total.

Replace all first writes a complete local History checkpoint. Every target is
checked again inside the edit transaction. Closing Search keeps one undo in
the current project. Relative positions track edits outside the replacement
spans. Overlapping changes or a removed file block the entire reversal.
After leaving the project, use the saved checkpoint for recovery.
