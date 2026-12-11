/**
 * `SettingsRoot` — the `/settings` route (#19.7), lazy-loaded by `main.tsx` so
 * the settings surface (and the provider/model client code it pulls in) stays
 * out of the main route chunks.
 *
 * Returns focus to the appropriate section when leaving What's New.
 */
import { useEffect, useRef } from "react";
import { SettingsApp } from "./components/SettingsApp.js";
import { WhatsNewApp, whatsNewLinkId } from "./components/WhatsNewApp.js";
import { sectionFromHash } from "./settings-sections.js";

export function SettingsRoot({ whatsNew = false }: { whatsNew?: boolean }) {
  const wasWhatsNew = useRef(false);
  useEffect(() => {
    if (!whatsNew && wasWhatsNew.current) {
      const section = sectionFromHash(window.location.hash);
      if (section) {
        const target = document.getElementById(section);
        if (target) {
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
        }
      } else {
        document.getElementById(whatsNewLinkId)?.focus();
      }
    }
    wasWhatsNew.current = whatsNew;
  }, [whatsNew]);

  return whatsNew ? <WhatsNewApp /> : <SettingsApp />;
}
