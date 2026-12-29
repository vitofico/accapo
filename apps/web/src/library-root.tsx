import { retireProjectSessions } from "./project-session-retirement.js";
import { liveProjectSessions } from "./project-live-sessions.js";
/**
 * `LibraryRoot` — the `/library` route (roadmap #12.3, routed in #19.4): the
 * project library / dashboard wired to the browser substrate. Supplies the
 * presentational `LibraryApp` with a real local `IdbProjectStore`, the
 * persisted local-profile `userId`, and an `onOpen` that launches a project in
 * the unified shell.
 *
 * Local-first: the registry lives in IndexedDB; opening a project navigates to
 * the persistent `/p/<id>` route via the router — a History-API push, no full
 * reload (the project shell keys its CRDT doc by that id).
 */
import {
  removeProjectLocalData,
  pendingProjectDeletions,
} from "./project-deletion.js";
import { startLibraryCopyQueue } from "./library-copy-queue.js";
import { forgetLibraryThumbnail } from "./library-thumbnail.js";
import { forgetLibraryEdits } from "./library-activity.js";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LibraryApp,
  type LibraryServerCopies,
  type ServerCopyState,
} from "./components/LibraryApp.js";
import {
  eraseServerCopy,
  saveCopyPreference,
  migrateCopyPreference,
  rememberSearchDeviceOnly,
  keepRecoveredProjectLocal,
  keepVerifiedLocalCopy,
  isCopyConfirmed,
  isLocalOnly,
  listServerCopies,
  restoreServerCopy,
  registerRestoredProject,
  serverCopyEnabled,
  setLocalOnly,
  uploadServerCopy,
  type ServerCopy,
} from "./server-copy.js";
import { configuredSyncUrlOverride, resolveSyncUrl } from "./share.js";
import { IdbProjectStore } from "./idb-project-store.js";
import { loadLocalProfile } from "./local-profile.js";
import { navigate, routeHref } from "./router.js";
import { ui } from "./ui-locale.js";
import {
  hostedConnectorEnabled,
  listConnectedProjects,
  type ConnectedProject,
} from "./hosted-connector.js";
import {
  markEinsteinDemoSeeded,
  setDurableSeed,
  shouldSeedEinsteinDemo,
} from "./durable-seed.js";
import { SAMPLE_PROJECT_NAME } from "./project-sample.js";
import { newId } from "./new-id.js";
import { getActiveAuthUser } from "./auth-gate.js";
import {
  managedSharingActive,
  revokeProjectHumanShares,
} from "./capability-rooms-client.js";

/**
 * Create the one preexisting Einstein demo project — ONCE per device. Registers
 * a registry row (so the card appears) + a DURABLE seed (so opening it boots the
 * demo content + history via `resolveBootSeed`), then sets the seed-once flag so
 * deleting the demo never resurrects it. Create is the only fallible step and
 * runs first, so a failure simply retries on the next load (flag stays unset).
 * Best-effort: any failure leaves the Projects page working, just demo-less.
 */
async function seedEinsteinDemoOnce(
  store: IdbProjectStore,
  ownerId: string,
): Promise<boolean> {
  if (!shouldSeedEinsteinDemo()) return false;
  const id = newId("proj");
  await store.createProject({ id, name: SAMPLE_PROJECT_NAME, ownerId });
  await store.updateProject(id, {
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  setDurableSeed(id, { kind: "einstein", name: SAMPLE_PROJECT_NAME });
  markEinsteinDemoSeeded(undefined, id);
  return true;
}

/**
 * Server copies for the library (ADR-0035). On a deployment that keeps them:
 * lists the account's copies, and brings the copy of every project this
 * browser holds up to date in the background, so a project needs no opening to
 * be on the server. A copy confirmed today is left alone until its project changes. Undefined where copies are off, and
 * then nothing here touches the network.
 */
function useServerCopies(
  store: IdbProjectStore,
  userId: string,
): LibraryServerCopies | undefined {
  const enabled = useMemo(() => serverCopyEnabled(), []);
  const manualUploads = useRef(new Map<string, AbortController>());
  const erasedProjectIds = useRef(new Set<string>());
  const queue = useRef<ReturnType<typeof startLibraryCopyQueue> | undefined>(
    undefined,
  );
  const [copies, setCopies] = useState<ServerCopy[] | null>(null);
  const [states, setStates] = useState<ReadonlyMap<string, ServerCopyState>>(
    new Map(),
  );
  const [accountLocalOnly, setAccountLocalOnly] = useState<string[]>([]);
  const [listingFailed, setListingFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const setState = (id: string, state: ServerCopyState) =>
    setStates((prev) => new Map(prev).set(id, state));
  const uploadState = (
    result: Awaited<ReturnType<typeof uploadServerCopy>>,
  ): ServerCopyState => {
    switch (result) {
      case "synced":
        return "server";
      case "assets":
        return "assets";
      case "empty":
        return "local";
      case "failed":
        return "unconfirmed";
    }
  };
  const syncUrl = () =>
    resolveSyncUrl(configuredSyncUrlOverride(), window.location);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      const [listed, held] = await Promise.all([
        listServerCopies(),
        store.listProjectsForUser(userId),
      ]);
      if (cancelled) return;
      setListingFailed(!listed.ok);
      const onServer = listed.ok ? listed.copies : [];
      const accountPrefs = listed.ok ? listed.localOnly : [];
      if (listed.ok) {
        for (const project of held.filter((p) => isLocalOnly(p.id))) {
          if (await migrateCopyPreference(project.id)) {
            accountPrefs.push(project.id);
            const index = onServer.findIndex((c) => c.projectId === project.id);
            if (index !== -1) onServer.splice(index, 1);
          }
          if (cancelled) return;
        }
      }
      for (const id of accountPrefs) rememberSearchDeviceOnly(id);
      setAccountLocalOnly(accountPrefs);
      const copyOf = (id: string) => onServer.find((c) => c.projectId === id);
      // A project kept in this browser only is skipped, unless it is connected
      // to the hosted connector: that replica exists by the person's choice.
      const pending = listed.ok
        ? held.filter(
            (p) =>
              !erasedProjectIds.current.has(p.id) &&
              !pendingProjectDeletions().includes(p.id) &&
              !isLocalOnly(p.id) &&
              (!accountPrefs.includes(p.id) || copyOf(p.id) !== undefined),
          )
        : [];
      const confirmed = new Set(
        pending.filter((p) => {
          const copy = copyOf(p.id);
          return copy !== undefined && isCopyConfirmed(p, copy);
        }),
      );
      setCopies(
        onServer.filter(
          (copy) => !erasedProjectIds.current.has(copy.projectId),
        ),
      );
      setStates(
        new Map(
          held.map((p) => [
            p.id,
            confirmed.has(p)
              ? "server"
              : pending.includes(p)
                ? "uploading"
                : !listed.ok && !isLocalOnly(p.id)
                  ? "unconfirmed"
                  : "local",
          ]),
        ),
      );
      queue.current = startLibraryCopyQueue(
        pending.filter((p) => !confirmed.has(p)),
        async (p, signal, onProgress) => {
          if (erasedProjectIds.current.has(p.id)) return;
          const result = await uploadServerCopy(p, copyOf(p.id), syncUrl(), {
            signal,
            onProgress,
          });
          if (cancelled || signal.aborted || erasedProjectIds.current.has(p.id))
            return;
          setState(p.id, uploadState(result));
        },
        {
          onFailure: (p) => {
            if (!cancelled) setState(p.id, "unconfirmed");
          },
        },
      );
      await queue.current.done;
    })().catch(() => {
      // The library reports registry upgrade errors. Never treat a failed
      // inventory as a successful sync or enqueue unverified copies.
      if (!cancelled) setCopies(null);
    });
    return () => {
      cancelled = true;
      queue.current?.stop();
      for (const controller of manualUploads.current.values())
        controller.abort();
      manualUploads.current.clear();
    };
  }, [enabled, store, userId, attempt]);

  // What the last attempt could not confirm is tried again once the connection is back.
  const unconfirmed = listingFailed || [...states.values()].includes("unconfirmed");
  useEffect(() => {
    if (!enabled || !unconfirmed) return;
    const resume = () => setAttempt((current) => current + 1);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, [enabled, unconfirmed]);

  if (!enabled) return undefined;
  return {
    copies,
    states,
    cancelUpload: (id) => {
      erasedProjectIds.current.add(id);
      queue.current?.cancel(id);
      manualUploads.current.get(id)?.abort();
    },
    isLocalOnly: (id) => accountLocalOnly.includes(id) || isLocalOnly(id),
    verifyRetainedServer: async (project) => {
      if (isLocalOnly(project.id)) return false;
      const live = liveProjectSessions(project.id);
      await Promise.all(live.map(session=>session.persistence?.flush?.()));
      const revisions = live.map(session=>session.project.revision());
      const inventory = await listServerCopies();
      if (!inventory.ok || inventory.localOnly.includes(project.id)) return false;
      const existing = inventory.copies.find(copy => copy.projectId === project.id);
      if (!existing) return false;
      const result = await uploadServerCopy(project, existing, syncUrl(), {verifyAssets:true});
      return result === "synced" && live.every((session,i)=>session.project.revision()===revisions[i]);
    },
    setLocalOnly: async (project, localOnly) => {
      let saved: {ok:true; warning?:string} | {ok:false;error:string};
      if (localOnly) {
        queue.current?.cancel(project.id);
        manualUploads.current.get(project.id)?.abort();
        await Promise.all(liveProjectSessions(project.id).map(session=>session.persistence?.flush?.()));
        const inventory = await listServerCopies();
        if (!inventory.ok) return "Cannot verify the latest server copy. Back up your work and retry when online.";
        const held = inventory.copies.find(copy=>copy.projectId===project.id);
        saved = held
          ? await keepVerifiedLocalCopy(held,syncUrl())
          : await saveCopyPreference(project.id,true);
      } else saved = await saveCopyPreference(project.id,false);
      if (!saved.ok) return saved.error;
      rememberSearchDeviceOnly(project.id, localOnly);
      setAccountLocalOnly((prev) =>
        localOnly
          ? [...prev, project.id]
          : prev.filter((id) => id !== project.id),
      );
      try {
        setLocalOnly(project.id, false);
      } catch {
        /* A legacy browser flag can still keep this project local. */
      }
      if (localOnly) {
        queue.current?.cancel(project.id);
        manualUploads.current.get(project.id)?.abort();
        setCopies((prev) =>
          prev === null ? prev : prev.filter((c) => c.projectId !== project.id),
        );
        setState(project.id, "local");
        return saved.warning ?? null;
      }
      setState(project.id, "uploading");
      const controller = new AbortController();
      manualUploads.current.set(project.id, controller);
      const result = await uploadServerCopy(project, undefined, syncUrl(), {
        signal: controller.signal,
      });
      manualUploads.current.delete(project.id);
      if (controller.signal.aborted)
        return "The copy request was cancelled. Your local project is kept.";
      setState(project.id, uploadState(result));
      return result === "failed"
        ? "The server copy could not be written. It is retried when you open the project or this page."
        : null;
    },
    restore: async (copy) => {
      const held = copies?.find((c) => c.projectId === copy.projectId);
      if (held === undefined)
        return {
          status: "failed",
          error: "This project is no longer on the server.",
        };
      const result = await restoreServerCopy(held, syncUrl());
      if (result === "empty")
        return {
          status: "failed",
          error:
            "The server has no text for this project yet. Open it once in the browser that holds it.",
        };
      if (result === "failed")
        return {
          status: "failed",
          error: "The server copy could not be fetched. Try again.",
        };
      try {
        await registerRestoredProject(store, copy, userId);
      } catch {
        return {status:"failed", error:"The draft was downloaded but registration failed. Check browser storage and retry."};
      }
      if (result === "restored-incomplete") {
        setState(copy.projectId, "assets");
        return { status: "incomplete" };
      }
      return { status: "restored" };
    },
    erase: async (projectId) => {
      erasedProjectIds.current.add(projectId);
      queue.current?.cancel(projectId);
      manualUploads.current.get(projectId)?.abort();
      const erased = await eraseServerCopy(projectId);
      if (!erased.ok) {
        erasedProjectIds.current.delete(projectId);
        return `${ui("The project was not deleted, because the server still holds it.")} ${ui(erased.error)}`;
      }
      setCopies(
        (previous) =>
          previous?.filter((copy) => copy.projectId !== projectId) ?? null,
      );
      setStates((previous) => {
        const next = new Map(previous);
        next.delete(projectId);
        return next;
      });
      return null;
    },
  };
}

async function revokeSharingBeforeDelete(
  projectId: string,
): Promise<string | null> {
  const revoked = await revokeProjectHumanShares(projectId, {
    deleteProject: true,
  });
  return revoked.ok ? null : `Project kept. ${revoked.error}`;
}

export function LibraryRoot() {
  const store = useMemo(() => new IdbProjectStore(), []);
  const userId = useMemo(() => loadLocalProfile().userId, []);
  const serverCopies = useServerCopies(store, userId);
  // 14-E: the signed-in user, published by the boot AuthGate before any shell
  // mounts. Read once (stable for this mount); null in auth-off runs.
  const authUser = useMemo(() => getActiveAuthUser(), []);

  // Seed the one-time Einstein demo before listing. The common (already-seeded)
  // case resolves synchronously — `shouldSeedEinsteinDemo()` is a localStorage
  // read — so there is no flash; only a genuinely-first run waits one async tick
  // for the registry write before the list renders (and thus includes the demo).
  const [seedReady, setSeedReady] = useState(() => !shouldSeedEinsteinDemo());

  useEffect(() => {
    if (seedReady) return;
    let cancelled = false;
    void (async () => {
      try {
        // StrictMode cleans up its probe effect before the first microtask.
        // Skip that cancelled mount before it can register a second sample.
        await Promise.resolve();
        if (!cancelled) await seedEinsteinDemoOnce(store, userId);
      } catch {
        /* best-effort — the Projects page still works without the demo */
      } finally {
        if (!cancelled) setSeedReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [seedReady, store, userId]);

  // Hosted connector without server copies (ADR-0034): the person's connected
  // projects, so those this device does not hold can be opened from their
  // server copy. No request is made where the connector is off, nor where
  // server copies are on: there the list above covers them and restores them.
  const [connected, setConnected] = useState<ConnectedProject[]>([]);
  useEffect(() => {
    if (!hostedConnectorEnabled() || serverCopyEnabled()) return;
    let cancelled = false;
    void listConnectedProjects().then((listed) => {
      if (!cancelled && listed.ok) setConnected(listed.projects);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const onOpen = (projectId: string) => {
    navigate(`/p/${encodeURIComponent(projectId)}`);
  };
  // First-run only: render nothing for the one async tick the demo seed takes,
  // so the list's initial load already includes the Einstein card.
  if (!seedReady) return null;
  return (
    <LibraryApp
      store={store}
      userId={userId}
      recovery={{
        list: () => store.recoverableProjects(userId),
        recover: async (project) => {
          try { keepRecoveredProjectLocal(project.id); }
          catch {
            if (serverCopyEnabled() || hostedConnectorEnabled()) throw new Error("Cannot save the local-only preference.");
          }
          await store.addMember(project.id, userId, "owner");
        },
      }}
      onOpen={onOpen}
      onOpenSettings={() => navigate("/settings")}
      connected={connected}
      onOpenConnected={(id) => navigate(routeHref({ kind: "connected", id }))}
      {...(serverCopies ? { serverCopies } : {})}
      {...(authUser && managedSharingActive()
        ? { beforeDelete: revokeSharingBeforeDelete }
        : {})}
      deletionPending={pendingProjectDeletions()}
      onDeleted={async (id) => {
        await store.updateProject(id, {});
        await retireProjectSessions(id);
        await removeProjectLocalData(id, {awaitRegistry:true});
        forgetLibraryEdits(id);
        await forgetLibraryThumbnail(id);
        try {
          setLocalOnly(id, false);
        } catch {
          /* a stale opt-out for a deleted project changes nothing */
        }
      }}
      {...(authUser ? { user: authUser } : {})}
    />
  );
}
