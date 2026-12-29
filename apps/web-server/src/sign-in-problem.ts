/** What the person reads when the identity provider sent them back without a session. */
const TEXTS = {
  en: {
    title: "Sign-in did not finish",
    again: "Sign in again",
    cancelled: "Sign-in was cancelled.",
    invalid: "The sign-in service did not complete the sign-in.",
    otherTab:
      "A newer sign-in was started in another tab. Finish that one, or start again.",
    expired:
      "This sign-in took too long, was already used, or was started in another browser.",
    unavailable:
      "The sign-in service is not answering correctly. Try again in a few minutes.",
    rejected: "The sign-in service sent an answer that could not be verified.",
  },
  it: {
    title: "Accesso non completato",
    again: "Accedi di nuovo",
    cancelled: "L'accesso è stato annullato.",
    invalid: "Il servizio di accesso non ha completato l'operazione.",
    otherTab:
      "Un accesso più recente è stato avviato in un'altra scheda. Completa quello oppure ricomincia.",
    expired:
      "Questo accesso ha richiesto troppo tempo, è già stato usato o è stato avviato in un altro browser.",
    unavailable:
      "Il servizio di accesso non risponde correttamente. Riprova tra qualche minuto.",
    rejected:
      "Il servizio di accesso ha inviato una risposta che non è stato possibile verificare.",
  },
} as const;

export type SignInProblem = Exclude<keyof (typeof TEXTS)["en"], "title" | "again">;

/**
 * A complete page: the app itself may not load for someone who is not signed in.
 * Like the app, it is Italian when the browser's first language is Italian.
 */
export function signInProblemPage(
  problem: SignInProblem,
  acceptLanguage = "",
): string {
  const language = /^\s*it(?![a-z])/i.test(acceptLanguage) ? "it" : "en";
  const text = TEXTS[language];
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text.title}</title>
<style>
:root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 32rem; margin: 20vh auto 0; padding: 0 1.5rem; }
h1 { font-size: 1.5rem; }
</style>
</head>
<body>
<main>
<h1>${text.title}</h1>
<p>${text[problem]}</p>
<p><a href="/auth/login">${text.again}</a></p>
</main>
</body>
</html>
`;
}
