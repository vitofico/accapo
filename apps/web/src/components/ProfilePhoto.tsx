import { useRef, useState } from "react";
import { libraryOwnerScope } from "../library-activity.js";
import { savePhoto, thumbnail, useProfilePhoto } from "../profile-photo.js";

export function ProfilePhoto({ name }: { name: string }) {
  const [scope] = useState(() => libraryOwnerScope());
  const photo = useProfilePhoto(scope);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function update(file: File | null) {
    setError("");
    setStatus("");
    setBusy(true);
    try {
      const value = file ? await thumbnail(file) : null;
      if (!input.current) return;
      if (!scope || scope !== libraryOwnerScope())
        throw new Error("Your profile changed. Reload and try again.");
      savePhoto(scope, value);
      setStatus(file ? "Profile photo saved." : "Profile photo removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t update your photo.");
    } finally {
      setBusy(false);
      if (!file) button.current?.focus();
    }
  }

  return (
    <div className="profile-photo" role="group" aria-label="Profile photo">
      <span className="profile-photo-preview">
        {photo ? (
          <img src={photo} alt="Profile photo" />
        ) : (
          <span aria-hidden="true">
            {Array.from(name.trim())[0]?.toUpperCase() ?? "?"}
          </span>
        )}
      </span>
      <div>
        <strong>Profile photo</strong>
        <p>
          Only visible to you in this browser. JPEG, PNG or WebP up to 5 MB.
        </p>
        <input
          hidden
          ref={input}
          type="file"
          aria-label="Choose profile photo"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void update(file);
          }}
        />
        <div className="profile-photo-actions">
          <button
            ref={button}
            className="settings-secondary"
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            {busy ? "Updating…" : photo ? "Change photo" : "Add photo"}
          </button>
          {photo && (
            <button
              className="settings-secondary"
              type="button"
              disabled={busy}
              onClick={() => void update(null)}
            >
              Remove photo
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <span className="sr-only" role="status">
          {status}
        </span>
      </div>
    </div>
  );
}
