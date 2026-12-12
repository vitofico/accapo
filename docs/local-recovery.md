# Local drafts and offline use

On a secure, static deployment, open **Projects → Offline access → Prepare offline access**. Wait for **Ready offline** before disconnecting. Preparation downloads the workspace, its workers, compiler and bundled fonts for this browser. You can reopen Projects or a local project URL, edit and compile. External packages, account checks, Git and connected services still need a network. An authenticated deployment keeps its live session check.

Each static build generates a worker scoped to its deploy path. Installation verifies SHA-256 digests of the static files before replacing the previous bundle. The worker falls back to those files on network failure. It never writes navigation responses, drafts, API responses or account data into the offline cache. Updates require temporary space for both bundles. Clearing site data or browser eviction can remove the app **and** local projects. Keep backups elsewhere.

## Saving and recovery

The save indicator tracks IndexedDB transaction completion. A connection indicator alone cannot confirm a write. Hiding a page requests a flush. Browsers can suppress leave warnings or terminate without one. Export pending work before reloading. A failed route can offer unsaved source text in JSON, which excludes images, fonts and version history. If a database was deleted in another tab, recover the open contents to a new local project.

Local tabs use Web Locks for initial seeding and cleanup. Active sessions hold shared leases. Cleanup skips deletion without exclusive access. BroadcastChannel delivers committed updates, and tabs reconcile on focus and page restoration. If coordination is unavailable, use one editor tab at a time.

When a local profile changes, expand **Recover projects from this browser**. Permanent deletion needs a writable journal. A pending cleanup keeps its original server choice through retries. Local removal can discard device-only history even when the server copy is current. Download a complete backup first. If verification fails, the library requires an explicit decision before discarding the local copy.

Git pushes replace the reviewed branch with regular text files. Use a separate branch for repositories with executable files, symlinks or submodules. If a publication times out, fetch the branch to check whether the server received it. A new review is required before another push. Accepting a Git import first saves a local version. Use the version history to compare or recover it.
