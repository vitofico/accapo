import { useEffect, useState } from "react";
import { deployBase, withBase } from "../base.js";

function ready(worker: ServiceWorker): Promise<boolean> {
  const channel = new MessageChannel();
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 5000);
    channel.port1.onmessage = (event) => finish(event.data === true);
    worker.postMessage("offline-ready", [channel.port2]);
  });
}
export function OfflinePreparation() {
  const [state, set] = useState<"absent" | "preparing" | "ready" | "failed">(
    "absent",
  );
  const supported =
    import.meta.env.PROD &&
    typeof window !== "undefined" &&
    !window.__GALLEY_CONFIG__ &&
    !document.querySelector('script[src="/config.js"]') &&
    "serviceWorker" in navigator &&
    window.isSecureContext;
  const url = withBase("/offline-worker.js");
  useEffect(() => {
    if (!supported) return;
    let active = true;
    void navigator.serviceWorker
      .getRegistration(deployBase())
      .then(async (registration) => {
        if (
          !registration?.active ||
          new URL(registration.active.scriptURL).pathname !== url
        )
          return;
        if ((await ready(registration.active)) && active)
          set((old) => (old === "absent" ? "ready" : old));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supported, url]);
  if (!supported) return null;
  const prepare = async () => {
    set("preparing");
    try {
      const registration = await navigator.serviceWorker.register(url, {
        scope: deployBase(),
        updateViaCache: "none",
      });
      const worker =
        registration.installing ?? registration.waiting ?? registration.active;
      if (!worker) throw new Error();
      if (worker.state !== "activated")
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (worker.state === "activated") resolve();
            else if (worker.state === "redundant") reject();
            else return;
            worker.removeEventListener("statechange", check);
          };
          worker.addEventListener("statechange", check);
          check();
        });
      set((await ready(worker)) ? "ready" : "failed");
    } catch {
      set("failed");
    }
  };
  return (
    <details>
      <summary>Offline access{state === "ready" ? " · Ready" : ""}</summary>
      <p>
        Download the workspace, compiler and bundled fonts for this browser.
        External packages and connected services still require a network. Keep a
        separate backup of your projects.
      </p>
      <button
        className="library-action"
        type="button"
        disabled={state === "preparing"}
        onClick={() => void prepare()}
      >
        {state === "preparing"
          ? "Downloading…"
          : state === "ready"
            ? "Update offline files"
            : "Prepare offline access"}
      </button>
      <p role="status" data-testid="offline-state">
        {state === "ready"
          ? "Ready offline"
          : state === "failed"
            ? "Could not finish. Check storage and connection, then retry."
            : ""}
      </p>
    </details>
  );
}
