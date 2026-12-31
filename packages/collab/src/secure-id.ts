/**
 * A CSPRNG id for something written into a shared room. Fails closed: a guessable
 * id is worse than no id. `label` names the caller in the error.
 */
export function mintSecureId(label: string): string {
  const c = (
    globalThis as {
      crypto?: {
        randomUUID?: () => string;
        getRandomValues?: (a: Uint8Array) => Uint8Array;
      };
    }
  ).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  if (c && typeof c.getRandomValues === "function") {
    const bytes = c.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  throw new Error(`${label}: a secure random source (crypto) is required to mint ids`);
}
