import { useCallback, useEffect, useRef, useState } from "react";
// Imported as a URL so Vite emits the worklet as a hashed asset. A literal
// "/src/audio/..." path works under `vite dev` but 404s in a production build,
// which would silently break mic capture after deploy.
import workletUrl from "../audio/pcm-recorder-worklet.js?url";
import { authEnabled, getAccessToken } from "../lib/supabase.js";

const WS_URL = import.meta.env.VITE_WS_URL || "ws://localhost:8000/ws/session";
const OUTPUT_SAMPLE_RATE = 24000;
const AI_SPEAKING_TIMEOUT_MS = 400; // no new audio chunk for this long => AI turn considered over
const MIC_LEVEL_POLL_MS = 60;
const SPEECH_LEVEL = 0.06; // mic level that counts as talking

const MAX_RECONNECT_ATTEMPTS = 4;
const RECONNECT_BASE_DELAY_MS = 800; // 0.8s, 1.6s, 3.2s, 6.4s

// How long the UI shows the "Interrupted" state after a barge-in, if the model
// doesn't start speaking again first.
const INTERRUPTED_FLAG_MS = 1600;
// Telemetry is sampled rather than set per event: audio chunks arrive ~10x/sec
// in each direction and shouldn't each trigger a render.
const TELEMETRY_POLL_MS = 500;

const EMPTY_TELEMETRY = {
  wsState: "none",
  turns: 0,
  bargeIns: 0,
  chunksIn: 0,
  chunksOut: 0,
  lastTurnLatencyMs: null,
  avgTurnLatencyMs: null,
};

function describeWsState(socket) {
  if (!socket) return "none";
  switch (socket.readyState) {
    case WebSocket.CONNECTING:
      return "connecting";
    case WebSocket.OPEN:
      return "open";
    case WebSocket.CLOSING:
      return "closing";
    default:
      return "closed";
  }
}

// Close codes where retrying immediately is pointless or rude: the server has
// made a policy decision (bad origin) or asked us to back off (rate limited).
// The user can still retry by hand.
const NO_AUTO_RETRY_CLOSE_CODES = new Set([1008, 1013]);

// Server-sent {type:"error"} codes worth an automatic retry. Everything else
// (misconfiguration, invalid start payload, rate limits) needs a human.
const RETRYABLE_SERVER_CODES = new Set(["upstream_error"]);

/** Add late feedback to the newest exchange that is still missing it. */
function attachFeedback(transcript, feedback) {
  const next = [...transcript];
  const userIndex = next.findLastIndex((turn) => turn.role === "user");
  if (userIndex !== -1 && !next[userIndex].feedback) {
    const { slangUsed: _slang, ...rest } = feedback;
    next[userIndex] = { ...next[userIndex], feedback: rest };
  }
  const aiIndex = next.findLastIndex((turn) => turn.role === "ai");
  if (aiIndex > userIndex && feedback.slangUsed.length > 0) {
    next[aiIndex] = { ...next[aiIndex], slangUsed: feedback.slangUsed };
  }
  return next;
}

function base64ToInt16Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

function int16ArrayToFloat32(int16) {
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) out[i] = int16[i] / 0x8000;
  return out;
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** Turn a getUserMedia rejection into something a user can act on. */
function describeMicError(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Microphone access was blocked. Allow it in your browser's site settings, then reconnect.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone found. Connect one and reconnect.";
    case "NotReadableError":
    case "TrackStartError":
      return "Your microphone is in use by another app. Close it and reconnect.";
    case "OverconstrainedError":
      return "Your microphone doesn't support the required audio format.";
    default:
      return `Could not start the microphone (${err?.name || "unknown error"}).`;
  }
}

function describeClose(event) {
  if (event.reason) return `Connection closed by the server: ${event.reason}`;
  switch (event.code) {
    case 1006:
      return "Connection lost. Is the backend running?";
    case 1008:
      return "The server refused the connection (origin not allowed).";
    case 1011:
      return "The server hit an internal error.";
    case 1013:
      return "The server is busy right now. Try again in a moment.";
    default:
      return `Connection closed unexpectedly (code ${event.code}).`;
  }
}

/** Disconnect a Web Audio node without caring whether it was ever connected. */
function safeDisconnect(node) {
  try {
    node?.disconnect();
  } catch {
    /* already disconnected */
  }
}

function safeCloseContext(ctx) {
  if (!ctx || ctx.state === "closed") return;
  // close() is async and rejects if the context is already closing.
  ctx.close().catch(() => {});
}

/**
 * Manages one live conversation: WebSocket lifecycle, mic capture, streamed
 * audio playback (with barge-in support), transcript, feedback events, live
 * mic input level, and whether the AI is currently speaking — the latter two
 * drive the dynamic mic-ring color in LiveSession.
 *
 * Lifecycle guarantees:
 *  - every resource (AudioContext x2, MediaStream, AudioWorkletNode, analyser,
 *    WebSocket, timers) is released by `teardown`, which runs on stop, on
 *    error, before each (re)connect, and on unmount;
 *  - `start` is epoch-guarded, so a slow `getUserMedia` or `addModule` that
 *    resolves after the component unmounts releases what it created instead of
 *    installing it;
 *  - abnormal socket closes are retried with exponential backoff, while policy
 *    closes and app-level errors stop and wait for the user.
 *
 * Audio formats are fixed by the Gemini Live API and must not change: 16 kHz
 * mono PCM16 in (the worklet downsamples), 24 kHz mono PCM16 out.
 */
export function useLiveSession() {
  // idle | connecting | listening | reconnecting | ended | error
  const [status, setStatus] = useState("idle");
  const [transcript, setTranscript] = useState([]); // {id, role, text, feedback?, slangUsed?}
  const [errorMessage, setErrorMessage] = useState(null);
  const [noticeMessage, setNoticeMessage] = useState(null); // non-error server notices
  const [micLevel, setMicLevel] = useState(0); // 0..1, updated ~16x/sec while listening
  const [aiSpeaking, setAiSpeaking] = useState(false);
  // True briefly after a barge-in, so the UI can show an "Interrupted" state
  // distinct from plain listening.
  const [interrupted, setInterrupted] = useState(false);
  const [telemetry, setTelemetry] = useState(EMPTY_TELEMETRY);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [closeInfo, setCloseInfo] = useState(null); // {code, reason}
  const [sessionId, setSessionId] = useState(null);
  // Last control the server confirmed applying: {action, value, at}. Drives the
  // transient "asked the AI to slow down" confirmation in the session UI.
  const [lastControl, setLastControl] = useState(null);

  const wsRef = useRef(null);
  const micContextRef = useRef(null);
  const micStreamRef = useRef(null);
  const micSourceRef = useRef(null);
  const workletNodeRef = useRef(null);
  const analyserRef = useRef(null);
  const micLevelIntervalRef = useRef(null);
  const aiSpeakingTimeoutRef = useRef(null);
  const interruptedTimeoutRef = useRef(null);
  const telemetryIntervalRef = useRef(null);

  // Counters live in a ref and are sampled into state on a timer — see
  // TELEMETRY_POLL_MS.
  const statsRef = useRef({
    turns: 0,
    bargeIns: 0,
    chunksIn: 0,
    chunksOut: 0,
    latencies: [],
    lastTurnLatencyMs: null,
  });
  // Response latency is measured from the last moment the mic heard the learner
  // to the first audio chunk of the reply: the gap they actually experience.
  // (Transcripts arrive late, so timing from those would flatter the result.)
  const lastUserActivityRef = useRef(null);
  const awaitingReplyRef = useRef(false);

  const playbackContextRef = useRef(null);
  const playbackQueueTimeRef = useRef(0); // next scheduled start time
  const activeSourcesRef = useRef([]); // currently scheduled/playing sources

  const pendingUserTurnRef = useRef("");
  const pendingAiTurnRef = useRef("");
  // Buffers the most recent feedback tool call until the turn it belongs to
  // flushes (on turn_complete), so it attaches to the right message even if
  // the model skips the tool call on some other turn. Positional pairing
  // (Nth feedback -> Nth user turn) breaks the moment any turn is skipped;
  // this ties feedback to a specific turn instead.
  const pendingFeedbackRef = useRef(null);

  // Keeps the args from the most recent start() call so reconnects (manual or
  // automatic) can retry without the caller needing to remember them.
  const lastStartArgsRef = useRef(null);

  // Bumped by every teardown. Async setup steps compare against their captured
  // value and bail out if it moved on under them.
  const epochRef = useRef(0);
  const userStoppedRef = useRef(false);
  const noRetryRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const startRef = useRef(null);

  const stopPlaybackImmediately = useCallback(() => {
    // Barge-in: the user started talking over the AI. Cut audio now.
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    }
    activeSourcesRef.current = [];
    if (playbackContextRef.current && playbackContextRef.current.state !== "closed") {
      playbackQueueTimeRef.current = playbackContextRef.current.currentTime;
    }
  }, []);

  /**
   * Release every resource this hook owns. Safe to call repeatedly and at any
   * point during setup.
   */
  const teardown = useCallback(
    ({ notifyServer = false } = {}) => {
      epochRef.current += 1;

      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (micLevelIntervalRef.current) {
        clearInterval(micLevelIntervalRef.current);
        micLevelIntervalRef.current = null;
      }
      if (aiSpeakingTimeoutRef.current) {
        clearTimeout(aiSpeakingTimeoutRef.current);
        aiSpeakingTimeoutRef.current = null;
      }
      if (interruptedTimeoutRef.current) {
        clearTimeout(interruptedTimeoutRef.current);
        interruptedTimeoutRef.current = null;
      }
      if (telemetryIntervalRef.current) {
        clearInterval(telemetryIntervalRef.current);
        telemetryIntervalRef.current = null;
      }

      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        // Detach handlers first: a close we initiated must not be mistaken for
        // a dropped connection and trigger a reconnect.
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          if (notifyServer && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "stop" }));
          }
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1000, "client ended session");
          }
        } catch {
          /* socket already dead */
        }
      }

      if (workletNodeRef.current) {
        workletNodeRef.current.port.onmessage = null;
        safeDisconnect(workletNodeRef.current);
        workletNodeRef.current = null;
      }
      safeDisconnect(analyserRef.current);
      analyserRef.current = null;
      safeDisconnect(micSourceRef.current);
      micSourceRef.current = null;

      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((track) => track.stop());
        micStreamRef.current = null;
      }
      safeCloseContext(micContextRef.current);
      micContextRef.current = null;

      stopPlaybackImmediately();
      safeCloseContext(playbackContextRef.current);
      playbackContextRef.current = null;
      playbackQueueTimeRef.current = 0;

      pendingUserTurnRef.current = "";
      pendingAiTurnRef.current = "";
      pendingFeedbackRef.current = null;
      awaitingReplyRef.current = false;
      lastUserActivityRef.current = null;
    },
    [stopPlaybackImmediately]
  );

  const playAudioChunk = useCallback((base64Data) => {
    const ctx = playbackContextRef.current;
    if (!ctx || ctx.state === "closed") return;

    const int16 = base64ToInt16Array(base64Data);
    const float32 = int16ArrayToFloat32(int16);

    const buffer = ctx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(playbackQueueTimeRef.current, now);
    source.start(startAt);
    playbackQueueTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
    };
  }, []);

  const markAiSpeaking = useCallback(() => {
    setAiSpeaking(true);
    if (aiSpeakingTimeoutRef.current) clearTimeout(aiSpeakingTimeoutRef.current);
    aiSpeakingTimeoutRef.current = setTimeout(() => {
      setAiSpeaking(false);
    }, AI_SPEAKING_TIMEOUT_MS);
  }, []);

  const clearAiSpeaking = useCallback(() => {
    if (aiSpeakingTimeoutRef.current) {
      clearTimeout(aiSpeakingTimeoutRef.current);
      aiSpeakingTimeoutRef.current = null;
    }
    setAiSpeaking(false);
  }, []);

  const flagInterrupted = useCallback(() => {
    setInterrupted(true);
    if (interruptedTimeoutRef.current) clearTimeout(interruptedTimeoutRef.current);
    interruptedTimeoutRef.current = setTimeout(
      () => setInterrupted(false),
      INTERRUPTED_FLAG_MS
    );
  }, []);

  const scheduleReconnect = useCallback(() => {
    const attempt = reconnectAttemptsRef.current + 1;
    reconnectAttemptsRef.current = attempt;
    const delay = RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1);

    setReconnectAttempt(attempt);
    setStatus("reconnecting");
    setErrorMessage(null);

    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      if (lastStartArgsRef.current) {
        startRef.current?.(lastStartArgsRef.current, { isRetry: true });
      }
    }, delay);
  }, []);

  const handleServerEvent = useCallback(
    (event) => {
      switch (event.type) {
        case "ready":
          setSessionId(event.session_id ?? null);
          reconnectAttemptsRef.current = 0;
          setReconnectAttempt(0);
          setStatus("listening");
          break;
        case "audio": {
          const stats = statsRef.current;
          stats.chunksOut += 1;
          if (awaitingReplyRef.current && lastUserActivityRef.current !== null) {
            const latency = performance.now() - lastUserActivityRef.current;
            stats.lastTurnLatencyMs = latency;
            stats.latencies.push(latency);
            awaitingReplyRef.current = false;
          }
          setInterrupted(false);
          playAudioChunk(event.data);
          markAiSpeaking();
          break;
        }
        case "interrupted":
          statsRef.current.bargeIns += 1;
          stopPlaybackImmediately();
          clearAiSpeaking();
          flagInterrupted();
          break;
        case "input_transcript":
          // Partial/incremental transcript of what the user said.
          pendingUserTurnRef.current += event.text;
          break;
        case "output_transcript":
          pendingAiTurnRef.current += event.text;
          break;
        case "turn_complete": {
          const userText = pendingUserTurnRef.current.trim();
          const aiText = pendingAiTurnRef.current.trim();
          const turnFeedback = pendingFeedbackRef.current;
          pendingUserTurnRef.current = "";
          pendingAiTurnRef.current = "";
          pendingFeedbackRef.current = null;
          statsRef.current.turns += 1;
          clearAiSpeaking();
          setInterrupted(false);
          setTranscript((prev) => {
            const next = [...prev];
            if (userText) {
              next.push({
                id: crypto.randomUUID(),
                role: "user",
                text: userText,
                feedback: turnFeedback
                  ? {
                      correctedText: turnFeedback.correctedText,
                      hadErrors: turnFeedback.hadErrors,
                      errorNotes: turnFeedback.errorNotes,
                      corrections: turnFeedback.corrections,
                    }
                  : null,
              });
            }
            if (aiText) {
              next.push({
                id: crypto.randomUUID(),
                role: "ai",
                text: aiText,
                slangUsed: turnFeedback ? turnFeedback.slangUsed : [],
              });
            }
            return next;
          });
          break;
        }
        case "feedback": {
          const feedback = {
            correctedText: event.corrected_text,
            hadErrors: event.had_errors,
            errorNotes: event.error_notes,
            corrections: event.corrections || [],
            slangUsed: event.slang_used || [],
          };
          if (pendingUserTurnRef.current || pendingAiTurnRef.current) {
            // It belongs to the turn in progress; attached when that flushes.
            pendingFeedbackRef.current = feedback;
          } else {
            // The AI speaks first and corrects afterwards, so this can land
            // just after its turn was already shown.
            setTranscript((prev) => attachFeedback(prev, feedback));
          }
          break;
        }
        case "control_applied":
          setLastControl({ action: event.action, value: event.value, at: Date.now() });
          break;
        case "session_limit":
          // The server's duration cap, not a failure. Stop cleanly and don't
          // reconnect into an immediate second cap.
          noRetryRef.current = true;
          userStoppedRef.current = true;
          setNoticeMessage(event.message || "This session reached its time limit.");
          setStatus("ended");
          break;
        case "error": {
          noRetryRef.current = !RETRYABLE_SERVER_CODES.has(event.code);
          const retryHint = event.retry_after_s
            ? ` Try again in ${event.retry_after_s}s.`
            : "";
          setErrorMessage(`${event.message || "The server reported an error."}${retryHint}`);
          setStatus("error");
          break;
        }
        case "closing":
          // The host's proxy delays a close the server starts, so hang up from
          // this side. ws.onclose then runs as usual.
          wsRef.current?.close();
          break;
        default:
          break;
      }
    },
    [playAudioChunk, stopPlaybackImmediately, markAiSpeaking, clearAiSpeaking, flagInterrupted]
  );

  const start = useCallback(
    async (
      { language, dialect, scenario, proficiency, customScenario = null },
      { isRetry = false } = {}
    ) => {
      lastStartArgsRef.current = { language, dialect, scenario, proficiency, customScenario };

      // Always start from a clean slate; this also invalidates any earlier
      // in-flight start() via the epoch bump.
      teardown();
      const epoch = epochRef.current;
      const stale = () => epochRef.current !== epoch;

      userStoppedRef.current = false;
      noRetryRef.current = false;
      setStatus("connecting");
      setErrorMessage(null);
      setNoticeMessage(null);
      setCloseInfo(null);
      setMicLevel(0);
      setAiSpeaking(false);
      setInterrupted(false);
      if (!isRetry) {
        // A retry keeps the transcript and counters: the model's context is
        // gone, but the user's history (and the recap built from it) is not.
        setTranscript([]);
        setTelemetry(EMPTY_TELEMETRY);
        statsRef.current = {
          turns: 0,
          bargeIns: 0,
          chunksIn: 0,
          chunksOut: 0,
          latencies: [],
          lastTurnLatencyMs: null,
        };
        reconnectAttemptsRef.current = 0;
        setReconnectAttempt(0);
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setErrorMessage(
          "This browser can't capture microphone audio here. Mic access needs https:// or localhost."
        );
        setStatus("error");
        return;
      }

      // --- Mic capture first -------------------------------------------------
      // Before the socket, deliberately: if the user denies the mic or has no
      // input device, no server session (and no rate-limit slot) is spent.
      let micContext;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            // Echo cancellation matters for barge-in: without it the AI's own
            // voice coming out of the speakers can re-trigger the server-side
            // VAD and interrupt the model mid-sentence.
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (stale()) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        micStreamRef.current = stream;

        micContext = new AudioContext();
        if (stale()) {
          safeCloseContext(micContext);
          return;
        }
        micContextRef.current = micContext;

        await micContext.audioWorklet.addModule(workletUrl);
        if (stale()) return; // teardown already closed the context

        const source = micContext.createMediaStreamSource(stream);
        micSourceRef.current = source;

        const worklet = new AudioWorkletNode(micContext, "pcm-recorder-processor");
        workletNodeRef.current = worklet;
        worklet.port.onmessage = (event) => {
          // Read the socket from the ref, not a closure: the worklet outlives
          // any single WebSocket across reconnects.
          const socket = wsRef.current;
          if (!socket || socket.readyState !== WebSocket.OPEN) return;
          socket.send(JSON.stringify({ type: "audio", data: arrayBufferToBase64(event.data) }));
          statsRef.current.chunksIn += 1;
        };
        source.connect(worklet);

        // Live mic input level, purely for the on-screen mic ring — separate
        // from the actual audio pipeline above (which uses the worklet).
        const analyser = micContext.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        analyserRef.current = analyser;

        const timeDomainData = new Uint8Array(analyser.fftSize);
        micLevelIntervalRef.current = setInterval(() => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteTimeDomainData(timeDomainData);
          let sumSquares = 0;
          for (let i = 0; i < timeDomainData.length; i++) {
            const centered = (timeDomainData[i] - 128) / 128;
            sumSquares += centered * centered;
          }
          const rms = Math.sqrt(sumSquares / timeDomainData.length);
          // RMS for normal speech is usually well under 1; scale up so the UI
          // has visible range, and clamp.
          const level = Math.min(1, rms * 4);
          setMicLevel(level);
          if (level > SPEECH_LEVEL && !aiSpeakingTimeoutRef.current) {
            lastUserActivityRef.current = performance.now();
            awaitingReplyRef.current = true;
          }
        }, MIC_LEVEL_POLL_MS);

        telemetryIntervalRef.current = setInterval(() => {
          const stats = statsRef.current;
          const average = stats.latencies.length
            ? stats.latencies.reduce((sum, value) => sum + value, 0) / stats.latencies.length
            : null;
          setTelemetry({
            wsState: describeWsState(wsRef.current),
            turns: stats.turns,
            bargeIns: stats.bargeIns,
            chunksIn: stats.chunksIn,
            chunksOut: stats.chunksOut,
            lastTurnLatencyMs: stats.lastTurnLatencyMs,
            avgTurnLatencyMs: average,
          });
        }, TELEMETRY_POLL_MS);
      } catch (err) {
        if (stale()) return;
        console.error("Mic setup failed", err);
        teardown();
        noRetryRef.current = true;
        setErrorMessage(describeMicError(err));
        setStatus("error");
        return;
      }

      // --- Playback (24kHz, to match Gemini Live's output rate) -------------
      const playbackContext = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
      if (stale()) {
        safeCloseContext(playbackContext);
        return;
      }
      playbackContextRef.current = playbackContext;
      playbackQueueTimeRef.current = playbackContext.currentTime;

      // --- Sign-in ----------------------------------------------------------
      // Fetched per attempt, because a token from an hour ago has expired.
      let accessToken = null;
      if (authEnabled) {
        accessToken = await getAccessToken().catch(() => null);
        if (stale()) return;
        if (!accessToken) {
          teardown();
          noRetryRef.current = true;
          setErrorMessage("You've been signed out. Sign in again to keep practising.");
          setStatus("error");
          return;
        }
      }

      // --- WebSocket --------------------------------------------------------
      let ws;
      try {
        ws = new WebSocket(WS_URL);
      } catch (err) {
        if (stale()) return;
        console.error("WebSocket construction failed", err);
        teardown();
        setErrorMessage(`Could not open a connection to ${WS_URL}.`);
        setStatus("error");
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (stale()) return;
        // A reconnect re-sends whatever level the learner last chose, so a
        // mid-session "slow down" isn't silently lost by the new session.
        ws.send(
          JSON.stringify({
            type: "start",
            language,
            dialect,
            scenario,
            proficiency: lastStartArgsRef.current?.proficiency ?? proficiency,
            custom_scenario: customScenario,
            // In the message, not the URL: URLs get written to logs.
            access_token: accessToken,
          })
        );
      };

      ws.onmessage = (msg) => {
        if (stale()) return;
        try {
          handleServerEvent(JSON.parse(msg.data));
        } catch (e) {
          console.error("Bad server message", e);
        }
      };

      ws.onerror = () => {
        // Browsers give no detail here for security reasons; onclose follows
        // with a code, so the user-facing message is decided there.
        console.warn("WebSocket error");
      };

      ws.onclose = (event) => {
        if (stale()) return;
        setCloseInfo({ code: event.code, reason: event.reason || "" });
        clearAiSpeaking();
        setMicLevel(0);
        setInterrupted(false);
        setTelemetry((previous) => ({ ...previous, wsState: "closed" }));

        if (userStoppedRef.current) {
          setStatus((s) => (s === "ended" ? s : "idle"));
          return;
        }

        const blocked =
          noRetryRef.current ||
          NO_AUTO_RETRY_CLOSE_CODES.has(event.code) ||
          reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS;

        if (!blocked) {
          scheduleReconnect();
          return;
        }

        setStatus("error");
        // Keep a specific server-sent message if we already have one.
        setErrorMessage((prev) => prev ?? describeClose(event));
      };
    },
    [teardown, handleServerEvent, clearAiSpeaking, scheduleReconnect]
  );

  // scheduleReconnect needs start, and start needs scheduleReconnect; the ref
  // breaks the cycle without making either callback unstable.
  useEffect(() => {
    startRef.current = start;
  }, [start]);

  const stop = useCallback(() => {
    userStoppedRef.current = true;
    reconnectAttemptsRef.current = 0;
    teardown({ notifyServer: true });
    setMicLevel(0);
    setAiSpeaking(false);
    setInterrupted(false);
    setReconnectAttempt(0);
    setTelemetry((previous) => ({ ...previous, wsState: "closed" }));
    setStatus((s) => (s === "error" || s === "ended" ? s : "idle"));
  }, [teardown]);

  /**
   * Send a mid-session control action: "slow_down", "explain", or
   * "set_proficiency" with a level id. Returns false if the socket isn't open.
   */
  const sendControl = useCallback((action, value = null) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;

    if (action === "set_proficiency" && value && lastStartArgsRef.current) {
      // Remember it for reconnects — see the start frame above.
      lastStartArgsRef.current.proficiency = value;
    }
    socket.send(JSON.stringify({ type: "control", action, value }));
    return true;
  }, []);

  const reconnect = useCallback(() => {
    reconnectAttemptsRef.current = 0;
    noRetryRef.current = false;
    if (lastStartArgsRef.current) {
      start(lastStartArgsRef.current, { isRetry: true });
    }
  }, [start]);

  // Last line of defence: whatever the caller does, unmounting this hook
  // releases the mic, both AudioContexts and the socket.
  useEffect(
    () => () => {
      userStoppedRef.current = true;
      teardown({ notifyServer: true });
    },
    [teardown]
  );

  return {
    status,
    transcript,
    errorMessage,
    noticeMessage,
    micLevel,
    aiSpeaking,
    interrupted,
    telemetry,
    reconnectAttempt,
    closeInfo,
    sessionId,
    lastControl,
    start,
    stop,
    reconnect,
    sendControl,
  };
}
