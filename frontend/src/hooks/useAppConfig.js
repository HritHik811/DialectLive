import { useCallback, useEffect, useRef, useState } from "react";
import { FALLBACK_CONFIG, fetchAppConfig } from "../config/languages.js";

// Free hosting spins a service down when idle and takes up to a minute to wake
// it, so one attempt with one timeout would drop almost every first visitor
// onto the offline stub. These values give the backend roughly 70 seconds in
// total to come back before we give up on it.
const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 1500;
const ATTEMPT_TIMEOUT_MS = 12000;

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Loads the language/dialect/scenario config from the backend on mount,
 * retrying while the backend wakes up.
 *
 * `source` tells the UI which of four states it's in:
 *   "loading"  — first attempt in flight, render a placeholder
 *   "waking"   — an attempt has already failed; the backend is probably
 *                cold-starting, so say so instead of spinning silently
 *   "remote"   — live config from GET /api/config
 *   "fallback" — every attempt failed; showing the offline stub plus a banner
 *
 * A successful fetch also means the backend is awake, which is what makes it
 * safe for the session screen to open a WebSocket immediately afterwards.
 */
export function useAppConfig() {
  const [config, setConfig] = useState(FALLBACK_CONFIG);
  const [source, setSource] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    setSource("loading");
    setAttempt(0);
    setError(null);

    let lastError = null;

    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      if (signal.aborted) return;
      setAttempt(n);

      try {
        const remote = await fetchAppConfig({ signal, timeoutMs: ATTEMPT_TIMEOUT_MS });
        if (signal.aborted) return;
        setConfig(remote);
        setSource("remote");
        setError(null);
        return;
      } catch (err) {
        if (signal.aborted) return;
        lastError = err;
        // Only now is it worth telling the user something is wrong — and the
        // likeliest something, on free hosting, is a sleeping backend.
        setSource("waking");
        if (n < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS, signal);
      }
    }

    if (signal.aborted) return;
    console.warn(`Falling back to offline config after ${MAX_ATTEMPTS} attempts:`, lastError);
    setConfig(FALLBACK_CONFIG);
    setSource("fallback");
    setError(
      lastError?.name === "AbortError"
        ? "The server didn't respond in time."
        : lastError?.message || "Could not reach the server."
    );
  }, []);

  useEffect(() => {
    load();
    return () => abortRef.current?.abort();
  }, [load]);

  return { config, source, attempt, error, reload: load };
}
