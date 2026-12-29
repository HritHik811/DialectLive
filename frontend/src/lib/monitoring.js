/**
 * Optional error reports to Sentry; does nothing unless VITE_SENTRY_DSN is set.
 * Reports carry the error only: no conversation text, clicks, URLs or user details.
 */
export async function initMonitoring() {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return;
  try {
    const Sentry = await import("@sentry/react");
    Sentry.init({
      dsn,
      environment: import.meta.env.MODE,
      maxBreadcrumbs: 0,
      beforeSend(event) {
        delete event.user;
        delete event.request;
        delete event.breadcrumbs;
        delete event.extra;
        return event;
      },
    });
  } catch (error) {
    console.warn("Error monitoring could not start", error);
  }
}
