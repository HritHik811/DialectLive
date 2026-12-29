import { useCallback, useEffect, useRef, useState } from "react";
import { saveSession, toRow } from "../lib/history.js";

const SAVE_DELAY_MS = 1500;

/**
 * Saves the conversation as it happens, so closing the tab loses at most the
 * last sentence. Returns "off" | "saving" | "saved" | "failed".
 */
export function useSessionSaver(enabled, transcript, meta) {
  const [state, setState] = useState("off");
  const idRef = useRef(crypto.randomUUID());
  const latestRef = useRef(null);
  const savedRef = useRef(null);
  const queueRef = useRef(Promise.resolve());

  const hasSpeech = transcript.some((turn) => turn.role === "user");
  latestRef.current = enabled && hasSpeech ? { transcript, meta } : null;

  const flush = useCallback(() => {
    // One save at a time, so an older version can't overwrite a newer one.
    queueRef.current = queueRef.current.then(async () => {
      const latest = latestRef.current;
      if (!latest || savedRef.current === latest.transcript) return;
      setState("saving");
      try {
        await saveSession(toRow(idRef.current, latest.transcript, latest.meta));
        savedRef.current = latest.transcript;
        setState("saved");
      } catch (error) {
        console.error("Could not save this session", error);
        setState("failed");
      }
    });
    return queueRef.current;
  }, []);

  useEffect(() => {
    if (!enabled || !hasSpeech) return undefined;
    const timer = setTimeout(flush, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, hasSpeech, transcript, flush]);

  // Leaving the screen: save whatever hasn't been saved yet.
  useEffect(() => () => void flush(), [flush]);

  return { state, retry: flush };
}
