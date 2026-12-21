import { useSyncExternalStore } from "react";

const changed = "galley:profile-photo";
const key = (scope: string) => "galley.profilePhoto.v1." + scope;
const maxLength = 100_000;

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useProfilePhoto(scope: string | null) {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        const value = scope && localStorage.getItem(key(scope));
        return value &&
          value.length <= maxLength &&
          /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value)
          ? value
          : null;
      } catch {
        return null;
      }
    },
    () => null,
  );
}

export function savePhoto(scope: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key(scope), value);
    else localStorage.removeItem(key(scope));
  } catch {
    throw new Error(
      "Couldn’t update your photo. Check browser storage and try again.",
    );
  }
  window.dispatchEvent(new Event(changed));
}

// Keep only a center-cropped thumbnail. Never persist the source or its metadata.
export async function thumbnail(file: File) {
  if (file.size > 5 * 1024 * 1024)
    throw new Error("Choose an image up to 5 MB.");
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (
    !(
      header.startsWith("\xff\xd8\xff") ||
      header.startsWith("\x89PNG\r\n\x1a\n") ||
      (header.startsWith("RIFF") && header.slice(8) === "WEBP")
    )
  ) {
    throw new Error("Choose a JPEG, PNG or WebP image.");
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Couldn’t read this image. Try another photo.");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image processing unavailable in this browser.");
    const { width, height } = bitmap;
    const side = Math.min(width, height);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 160, 160);
    ctx.drawImage(
      bitmap,
      (width - side) / 2,
      (height - side) / 2,
      side,
      side,
      0,
      0,
      160,
      160,
    );
    const data = canvas.toDataURL("image/jpeg", 0.88);
    if (!data.startsWith("data:image/jpeg;base64,") || data.length > maxLength)
      throw new Error("Couldn’t resize this image. Try another photo.");
    return data;
  } finally {
    bitmap.close();
  }
}
