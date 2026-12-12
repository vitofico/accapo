/** A second stop signal must neither interrupt accepted work nor restart its deadline. */
export function drainOnSignal(close, timeoutMs) {
  let draining = false;
  const stop = () => {
    if (draining) return;
    draining = true;
    setTimeout(() => process.exit(1), timeoutMs).unref();
    close(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
