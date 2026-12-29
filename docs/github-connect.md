# Review a GitHub snapshot

1. Open a project, choose **Git sync** and select GitHub. Connect your account
   and choose the repository and branch for this project. Use a dedicated branch
   to avoid replacing unrelated files.
2. Select **Review push** and check the destination, added files and removals.
   Choose **Cancel push** to change the destination, or **Publish reviewed
   snapshot** to replace the branch tree. A changed branch tip requires review again.
3. Choose **Fetch** to compare the remote snapshot with the current project.
   **Discard** closes the comparison and leaves the manuscript untouched.
4. Fetch again when ready. Review each difference, then choose **Import these
   changes**. If the project changed, read the refreshed comparison before
   approving again. Wait for the local save to finish before closing the editor.

Git operations are manual. The live project remains authoritative. To transfer
images, fonts and local milestones, use the [project archive](device-transfer.md).

## Why the REST API, not git smart-HTTP

The existing git-sync panel pushes over git smart-HTTP via isomorphic-git —
which works against remotes that serve CORS, but **github.com's git endpoints
send no CORS headers**, so a browser cannot reach them. `api.github.com` does.
The GitHub path therefore projects the snapshot through the REST **Git Data
API** instead:

1. `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` — the parent commit.
   The browser first previews a full file list, including removals and metadata.
   A new branch starts without a parent. For an empty repository the Contents
   API creates an initial commit, whose SHA becomes the parent.
2. `POST …/git/blobs` — one UTF-8 blob for each empty file, and for each file
   that would take the text inside step 3 over 1 MiB. Most pushes send none.
3. `POST …/git/trees` — one full tree, with the other files as text inside it
   (no `base_tree`: the snapshot replaces the branch; nested paths are plain
   `a/b.typ` entries).
4. `POST …/git/commits` — parented on (1) when it existed. Exactly
   `{message, tree, parents}`: no author/committer is sent, so GitHub attributes
   both to the token owner (see *Attribution* below).
5. `PATCH …/git/refs/heads/{branch}` with `force: false`, or create a new ref.
   A changed tip requires a fresh review. Fetch before reconciling changes.

The reviewed tree comes from the current project and includes the manifest,
instructions and workbench records. A push replaces the entire branch tree.
Choose a dedicated branch to preserve unrelated files. A text snapshot cannot
carry binary assets. Use a project archive for images and fonts. Both transports
reject invalid UTF-8 and NUL bytes before showing an import. Import compares the
entire current tree again on approval and refreshes the comparison on change.

## Attribution on pushed commits

GitHub snapshot commits use the authenticated PAT owner as the linked author;
Galley records project contributors in `Galley-Contributor:` and
`Co-authored-by:` trailers, but synthesized `@users.galley.local` addresses do
not link those contributors to GitHub accounts or contribution graphs.

Concretely:

- **Author / committer** — neither is sent. The commit body is exactly
  `{message, tree, parents}`, so GitHub fills both from the authenticated token
  owner. Under the personal-PAT model that IS the person pushing, and it is a
  real, verified identity — avatar, profile link, contribution-graph credit.
  Supplying Galley's synthesized identity instead would trade all of that for an
  unlinkable address (and because an omitted `committer` defaults to the
  *author*, it would take both fields down).
- **Trailers** — `Galley-Contributor:` per distinct contributor (the source of
  truth Galley reads back), plus `Co-authored-by:` for every contributor other
  than the pusher, who already authors the commit. They are written by the same
  `encodeMessage` the local version store uses, so the remote and the local git
  projection cannot drift into two formats.

The trailers are a **record**, not GitHub credit. GitHub only connects a commit
author or a `Co-authored-by:` trailer to an account when the email is a
**verified email on that account**, and a synthesized `@users.galley.local`
address never is — so contributors named in trailers get no avatar, no profile
link, and no contribution-graph credit. Real GitHub identities need real
verified emails, which Galley does not have in local mode.

Display names come from collaborators (they are CRDT data), so they are treated
as untrusted input. Every trailer value is CR/LF-stripped, angle-bracket-stripped
and length-bounded before it reaches a commit, holding two invariants: a name
cannot forge a trailer line of its own, and each emitted `Co-authored-by:` line
carries **exactly one** `<…>` address — always the synthesized one. The second
invariant matters because a label like `Bob <ceo@company.com>` would otherwise put
a second address on the line, and which one a reader credits then depends on
whether its parser is greedy or lazy — which Galley does not control.

## Token handling (security posture)

- The connection can last for this session or be remembered in this browser.
  Requests go directly to `api.github.com`.
- The token is **write-only from the screen**: the input is a password field
  that is cleared after every attempt; UI renders only the structurally
  token-free redacted view (login + repo + `hasToken`).
- Every surfaced error is token-scrubbed — the literal, URL-encoded, base64,
  and `Bearer …` wire forms (the `redactRemoteError` discipline, applied to the
  REST path in `github-api.ts`).
- Failures map to a small typed vocabulary (`bad-token` / `not-found` /
  `rate-limited` / `conflict` / `network` / `invalid` / `too-large`) so the UI
  shows honest copy, never raw wire text alone.
- Error excerpts have a short limit. Successful tree and blob responses use
  separate bounded sizes to accommodate the file listing and base64 encoding.

### Which token to create

- **Classic PAT**: the `repo` scope (also needed to create a repository from
  the settings section).
- **Fine-grained PAT**: *Contents: read & write* on the target repository
  (repo creation is not covered by fine-grained contents permissions).

## Snapshot limits

Each snapshot covers up to 500 text files and 10 MiB. The browser remembers
one account connection, with a separate repository and branch per project.
A GitHub snapshot cannot carry binary assets or serve as a complete backup.

The REST client lives in `apps/web/src/github-api.ts`, the connection in
`apps/web/src/github-connect.ts` and the snapshot operations in
`apps/web/src/git-sync-ops.ts`. See `apps/web/e2e/github-connect.spec.ts`
for the offline test of comparison, discard, approval and reload.
