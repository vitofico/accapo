/** What the person reads when the identity provider sent them back without a session. */
const PROBLEMS = {
  cancelled: "Sign-in was cancelled.",
  invalid: "The sign-in service did not complete the sign-in.",
  otherTab:
    "A newer sign-in was started in another tab. Finish that one, or start again.",
  expired:
    "This sign-in took too long, was already used, or was started in another browser.",
  unavailable:
    "The sign-in service is not answering correctly. Try again in a few minutes.",
  rejected: "The sign-in service sent an answer that could not be verified.",
} as const;

export type SignInProblem = keyof typeof PROBLEMS;

/** A complete page: the app itself may not load for someone who is not signed in. */
export function signInProblemPage(problem: SignInProblem): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in did not finish</title>
<style>
:root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 32rem; margin: 20vh auto 0; padding: 0 1.5rem; }
h1 { font-size: 1.5rem; }
</style>
</head>
<body>
<main>
<h1>Sign-in did not finish</h1>
<p>${PROBLEMS[problem]}</p>
<p><a href="/auth/login">Sign in again</a></p>
</main>
</body>
</html>
`;
}
