/**
 * App configuration loader.
 *
 * The authoritative list of languages, dialects and scenarios lives in
 * `backend/personas.py` and is served by `GET /api/config`. This module only
 * fetches and normalises it — it deliberately no longer keeps a parallel copy,
 * because two hand-maintained lists is how `id` values drift out of sync, and
 * those ids are sent verbatim in the WebSocket "start" message.
 *
 * About FALLBACK_CONFIG: it is NOT a mirror of the backend. It is a minimal
 * offline stub so the UI renders something instead of a blank screen when the
 * config fetch fails. Note that the same backend serves the WebSocket, so if
 * /api/config is unreachable a session can't start either — the fallback's job
 * is to show the app's shape and surface a clear error, not to be usable. It is
 * tagged `isFallback: true` and the UI shows a banner whenever it's in use.
 */

// Per-attempt timeout. Generous because free hosting sleeps when idle: a
// cold start can hold the request open for the better part of a minute while
// the instance wakes. useAppConfig retries around this, so a slow first
// attempt costs a retry rather than dropping straight to the offline stub.
const DEFAULT_FETCH_TIMEOUT_MS = 12000;

function deriveApiBase() {
  const explicit = import.meta.env.VITE_API_URL;
  if (explicit) return explicit.replace(/\/+$/, "");

  // Derive from the WebSocket URL so a deployment only has to configure one
  // variable: ws://host:port/ws/session -> http://host:port
  const wsUrl = import.meta.env.VITE_WS_URL;
  if (wsUrl) {
    try {
      const url = new URL(wsUrl);
      url.protocol = url.protocol === "wss:" ? "https:" : "http:";
      url.pathname = "";
      url.search = "";
      url.hash = "";
      return url.toString().replace(/\/+$/, "");
    } catch {
      /* malformed VITE_WS_URL — fall through to the default */
    }
  }
  return "http://localhost:8000";
}

export const API_BASE = deriveApiBase();

export const FALLBACK_CONFIG = {
  isFallback: true,
  languages: [
    {
      id: "en",
      name: "English",
      code: "GB",
      flag: "🇬🇧",
      dialects: [
        { id: "us_general", label: "American", sub: "General American" },
        { id: "uk_london", label: "British", sub: "London" },
      ],
    },
  ],
  scenarios: [
    {
      id: "street_food",
      label: "Ordering street food",
      description: "Quick, lively exchange at a busy food stall.",
    },
    {
      id: "directions",
      label: "Asking a rushed local for directions",
      description: "Stop someone in a hurry and ask the way.",
    },
  ],
  proficiencyLevels: [
    { id: "a2_b1", label: "A2 / B1", description: "Slower and simpler.", isDefault: false },
    { id: "b2", label: "B2", description: "Normal conversational pace.", isDefault: true },
    { id: "c1_native", label: "C1 / Native", description: "Full speed and slang.", isDefault: false },
  ],
  defaultProficiency: "b2",
  customScenario: { id: "custom", maxChars: 160 },
};

/** Keep only well-formed entries, so one bad record can't blank the picker. */
function normalise(payload) {
  const languages = (Array.isArray(payload?.languages) ? payload.languages : [])
    .filter((lang) => lang && lang.id && Array.isArray(lang.dialects))
    .map((lang) => ({
      id: lang.id,
      name: lang.name ?? lang.id,
      code: lang.code ?? "",
      flag: lang.flag ?? "",
      dialects: lang.dialects
        .filter((dialect) => dialect && dialect.id)
        .map((dialect) => ({
          id: dialect.id,
          label: dialect.label ?? dialect.id,
          sub: dialect.sub ?? "",
          fullLabel: dialect.fullLabel ?? dialect.label ?? dialect.id,
        })),
    }))
    .filter((lang) => lang.dialects.length > 0);

  const scenarios = (Array.isArray(payload?.scenarios) ? payload.scenarios : [])
    .filter((scenario) => scenario && scenario.id)
    .map((scenario) => ({
      id: scenario.id,
      label: scenario.label ?? scenario.id,
      description: scenario.description ?? "",
    }));

  const proficiencyLevels = (
    Array.isArray(payload?.proficiencyLevels) ? payload.proficiencyLevels : []
  )
    .filter((level) => level && level.id)
    .map((level) => ({
      id: level.id,
      label: level.label ?? level.id,
      description: level.description ?? "",
      isDefault: Boolean(level.isDefault),
    }));

  const defaultProficiency =
    payload?.defaultProficiency ||
    proficiencyLevels.find((level) => level.isDefault)?.id ||
    proficiencyLevels[0]?.id ||
    FALLBACK_CONFIG.defaultProficiency;

  // maxChars mirrors the server's cap so the textarea can't let someone type a
  // description that would be silently truncated on arrival.
  const customScenario = {
    id: payload?.customScenario?.id ?? FALLBACK_CONFIG.customScenario.id,
    maxChars:
      Number(payload?.customScenario?.maxChars) || FALLBACK_CONFIG.customScenario.maxChars,
  };

  return {
    languages,
    scenarios,
    proficiencyLevels: proficiencyLevels.length
      ? proficiencyLevels
      : FALLBACK_CONFIG.proficiencyLevels,
    defaultProficiency,
    customScenario,
    isFallback: false,
  };
}

/**
 * Fetch `/api/config`. Resolves with a normalised config, or throws so the
 * caller can decide between retrying and dropping to FALLBACK_CONFIG.
 */
export async function fetchAppConfig({ signal, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  // Honour an external abort (component unmount) as well as the timeout.
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener("abort", onExternalAbort);

  try {
    const response = await fetch(`${API_BASE}/api/config`, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Config request failed (HTTP ${response.status})`);
    }
    const config = normalise(await response.json());
    if (config.languages.length === 0 || config.scenarios.length === 0) {
      throw new Error("Config response contained no usable languages or scenarios");
    }
    return config;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onExternalAbort);
  }
}

export function findLanguage(config, languageId) {
  return config.languages.find((lang) => lang.id === languageId) ?? null;
}

export function findDialect(language, dialectId) {
  return language?.dialects.find((dialect) => dialect.id === dialectId) ?? null;
}

export function findScenario(config, scenarioId) {
  return config.scenarios.find((scenario) => scenario.id === scenarioId) ?? null;
}
