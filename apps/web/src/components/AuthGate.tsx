/**
 * `AuthGate` (14-E) — the boot-time auth gate. Mounted by `main.tsx` ONLY when
 * the server-rendered runtime config says auth is on (`isAuthEnabled`); in
 * every other run this module's code never mounts and boot is byte-for-byte
 * the no-auth behavior.
 *
 * Three states, all decided by ONE `/auth/me` round-trip (the pure logic lives
 * in `auth-gate.ts`):
 *   - checking      → the same paper and print treatment as route loading;
 *   - unauthenticated → the full-screen sign-in card (below) — `/auth/login`
 *                     with the current location as `returnTo`;
 *   - authenticated → the app renders normally; the user is published via
 *                     `setActiveAuthUser` BEFORE the children mount so the
 *                     shells can show the account chip.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  checkSession,
  setActiveAuthUser,
  signInUrl,
  type AuthState,
} from "../auth-gate.js";
import "./auth-gate.css";
import { BrandLoading } from "./BrandLoading.js";

/** The polished first-impression screen: brand, one line, one action. */
function SignInScreen() {
  let signedOut = false;
  try {
    signedOut = sessionStorage.getItem("galley.signout.confirmed") === "1";
  } catch {
    /* Optional receipt. */
  }
  return (
    <div className="auth-shell" data-testid="auth-signin">
      <main className="auth-card" aria-labelledby="auth-card-title">
        <span
          className="brand product-wordmark auth-card-brand"
          id="auth-card-title"
        >
          <span className="brand-word">Accapo</span>
        </span>
        {signedOut && (
          <p role="status">
            Sign-out confirmed by this server. Your documents and pending edits
            remain on this device. Your organization’s identity-provider session
            may still be active.
          </p>
        )}
        <p className="auth-card-tagline">
          Write, review, and typeset with Typst.
        </p>
        <button
          type="button"
          className="auth-signin-btn"
          data-testid="auth-signin-button"
          onClick={() =>
            window.location.assign(
              signInUrl(window.location.pathname, window.location.search, window.location.hash),
            )
          }
        >
          Sign in
        </button>
        <p className="auth-card-hint">
          You’ll continue to your organization’s sign-in page and come right
          back to your work.
        </p>
      </main>
    </div>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState | null>(null);
  const [attempt, retry] = useState(0);
  const tryAgain = () => {
    setState(null);
    retry((n) => n + 1);
  };

  useEffect(() => {
    let alive = true; // StrictMode double-mount: only the live effect commits
    void checkSession((input, init) => fetch(input, init)).then((next) => {
      if (!alive) return;
      if (next.kind === "authenticated") {
        try {
          sessionStorage.removeItem("galley.signout.confirmed");
        } catch {
          /* Optional receipt. */
        }
      }
      setActiveAuthUser(next.kind === "authenticated" ? next.user : null);
      setState(next);
    });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const unavailable = state?.kind === "unavailable";
  useEffect(() => {
    if (!unavailable) return;
    window.addEventListener("online", tryAgain, { once: true });
    return () => window.removeEventListener("online", tryAgain);
  }, [unavailable]);

  if (state === null) {
    // Session readiness owns the duration; there is no minimum splash delay.
    return (
      <div data-testid="auth-checking">
        <BrandLoading label="Checking your session…" />
      </div>
    );
  }
  if (state.kind === "unauthenticated") return <SignInScreen />;
  if (state.kind === "unavailable") return <main className="auth-shell">
    <div className="auth-card" role="alert">
      <p>We couldn’t verify your session. Check your connection and try again.</p>
      <button className="auth-signin-btn" onClick={tryAgain}>Retry</button>
    </div>
  </main>;
  return <>{children}</>;
}
