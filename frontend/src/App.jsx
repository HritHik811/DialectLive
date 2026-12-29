import { useEffect, useState } from "react";
import AuthScreen from "./components/AuthScreen.jsx";
import History from "./components/History.jsx";
import Privacy from "./components/Privacy.jsx";
import LandingPage from "./components/LandingPage.jsx";
import Brand from "./components/Brand.jsx";
import PersonaSelector from "./components/PersonaSelector.jsx";
import ScenarioSelector from "./components/ScenarioSelector.jsx";
import LiveSession from "./components/LiveSession.jsx";
import { useAppConfig } from "./hooks/useAppConfig.js";
import { useAuth } from "./hooks/useAuth.js";
import { supabase } from "./lib/supabase.js";
import { findDialect, findLanguage, findScenario } from "./config/languages.js";

// Signing in with Google leaves the page and comes back to a fresh one, so
// remember that the visitor was on their way in.
const RETURNING_KEY = "dialectlive:signing-in";

function returningFromSignIn(next) {
  try {
    if (next === undefined) return sessionStorage.getItem(RETURNING_KEY) === "1";
    if (next) sessionStorage.setItem(RETURNING_KEY, "1");
    else sessionStorage.removeItem(RETURNING_KEY);
  } catch {
    /* storage blocked: they just land on the front page instead */
  }
  return false;
}

export default function App() {
  // Languages, dialects and scenarios come from the backend (GET /api/config),
  // which is the single source of truth. See hooks/useAppConfig.js for the
  // loading / fallback states.
  const { config, source, error: configError, reload } = useAppConfig();

  // landing | persona | scenario | session | history | privacy
  const [step, setStep] = useState(() => window.location.pathname === "/privacy" ? "privacy" : returningFromSignIn() ? "persona" : "landing");
  const [previousStep, setPreviousStep] = useState("landing");
  const auth = useAuth();
  const [persona, setPersona] = useState(null); // {language, dialect, languageName, dialectLabel}
  const [scenario, setScenario] = useState(null); // scenario id ("custom" for user-authored)
  const [scenarioLabel, setScenarioLabel] = useState("");
  const [customScenario, setCustomScenario] = useState(null); // user's own description
  const [proficiency, setProficiency] = useState(null); // null until the user picks

  // Until the learner chooses, follow whatever the server says the default is.
  const effectiveProficiency = proficiency ?? config.defaultProficiency;

  function handlePersonaSelect({ language, dialect }) {
    const lang = findLanguage(config, language);
    const d = findDialect(lang, dialect);
    if (!lang || !d) return;

    setPersona({
      language,
      dialect,
      languageName: lang.name,
      dialectLabel: d.label,
    });
    setStep("scenario");
  }

  function handleScenarioSelect(scenarioId, { customScenario: description } = {}) {
    if (scenarioId === config.customScenario.id) {
      if (!description) return;
      setScenario(scenarioId);
      setCustomScenario(description);
      setScenarioLabel(description);
    } else {
      const s = findScenario(config, scenarioId);
      if (!s) return;
      setScenario(scenarioId);
      setCustomScenario(null);
      setScenarioLabel(s.label);
    }
    setStep("session");
  }

  useEffect(() => {
    if (auth.status === "signedIn") returningFromSignIn(false);
  }, [auth.status]);

  useEffect(() => { const path = step === "privacy" ? "/privacy" : "/"; if (window.location.pathname !== path) window.history.replaceState(null, "", path + window.location.search); }, [step]); const signedIn = auth.status === "signedIn";
  const isPublic = step === "landing" || step === "privacy";
  // Checked on every render rather than once at the door, so signing out in
  // another tab closes this one too. The server enforces it independently.
  const mustSignIn = auth.status === "signedOut" && !isPublic;
  const mustResetPassword = auth.status === "recovery";
  const restoring = auth.status === "loading" && !isPublic;
  const gated = mustSignIn || mustResetPassword || restoring;

  function begin() {
    if (auth.status !== "signedIn" && auth.status !== "off") returningFromSignIn(true);
    setStep("persona");
  }

  function visit(next) {
    if (step !== next) setPreviousStep(step === "history" || step === "privacy" ? previousStep : step);
    setStep(next);
  }

  async function signOut() {
    await supabase.auth.signOut({ scope: "local" });
    setStep("landing");
  }

  // The landing and live-session screens each render their own full-width
  // header/nav, so the generic brand bar only shows for the two picker steps.
  const showGenericHeader = gated || (step !== "landing" && step !== "session");
  const isPicking = !gated && (step === "persona" || step === "scenario");
  // "waking" is "loading" that has already missed once — on free hosting
  // that means the backend is cold-starting, which is worth saying out loud
  // rather than showing a spinner for a minute.
  const isResolving = source === "loading" || source === "waking";

  return (
    <div className="app-shell">
      {showGenericHeader && (
        <header className="app-header">
          <Brand onClick={mustResetPassword ? undefined : () => setStep("landing")} />
          {signedIn && (
            <nav className="account-nav">
              <span className="account-email">{auth.user?.email}</span>
              <button onClick={() => visit("history")}>History</button>
              <button onClick={signOut}>Sign out</button>
            </nav>
          )}
        </header>
      )}

      <main
        className={`app-main${
          !gated && (step === "session" || step === "landing") ? " app-main-session" : ""
        }`}
      >
        {restoring && !mustResetPassword && <p className="config-loading">Signing you in…</p>}

        {(mustSignIn || mustResetPassword) && (
          <AuthScreen
            key={mustResetPassword ? "recovery" : "signin"}
            recovery={mustResetPassword}
            onBack={mustResetPassword ? null : () => setStep("landing")}
            onPrivacy={() => visit("privacy")}
          />
        )}

        {!gated && step === "landing" && (
          <LandingPage
            config={source === "remote" ? config : null}
            signedIn={signedIn}
            onStart={begin}
            onPrivacy={() => visit("privacy")}
          />
        )}

        {!gated && step === "privacy" && <Privacy onBack={() => setStep(previousStep)} />}

        {!gated && step === "history" && signedIn && (
          <History onBack={() => setStep(previousStep)} onPractise={() => setStep("persona")} />
        )}

        {isPicking && source === "fallback" && (
          <div className="config-banner">
            <span>
              Couldn't load the language list from the server
{configError ? ` (${configError})` : ""}. You can look around, but a conversation won't
              start until the server is back.
            </span>
            <button className="config-banner-retry" onClick={reload}>
              Retry
            </button>
          </div>
        )}

        {isPicking && isResolving && (
          <div className="panel">
            <div className="config-loading">
              {source === "waking"
                ? "Waking the server. After a quiet spell this can take up to a minute."
                : "Loading languages…"}
            </div>
          </div>
        )}

        {isPicking && step === "persona" && !isResolving && (
          <PersonaSelector languages={config.languages} onSelect={handlePersonaSelect} />
        )}

        {isPicking && step === "scenario" && !isResolving && persona && (
          <ScenarioSelector
            persona={persona}
            scenarios={config.scenarios}
            proficiencyLevels={config.proficiencyLevels}
            proficiency={effectiveProficiency}
            onProficiencyChange={setProficiency}
            customScenario={config.customScenario}
            onSelect={handleScenarioSelect}
            onBack={() => setStep("persona")}
          />
        )}

        {!gated && step === "session" && persona && scenario && (
          <LiveSession
            persona={{ ...persona, scenario, customScenario }}
            scenarioLabel={scenarioLabel}
            proficiencyLevels={config.proficiencyLevels}
            initialProficiency={effectiveProficiency}
            onProficiencyChange={setProficiency}
            onExit={() => setStep("scenario")}
          />
        )}
      </main>
    </div>
  );
}
