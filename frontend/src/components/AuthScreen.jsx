import { useState } from "react";
import { supabase } from "../lib/supabase.js";

const MIN_PASSWORD = 10;

const COPY = {
  signin: { title: "Welcome back", button: "Sign in" },
  signup: { title: "Create your account", button: "Create account" },
  forgot: { title: "Reset your password", button: "Email me a link" },
  recovery: { title: "Choose a new password", button: "Save password" },
};

/** Turn a Supabase error into something useful that reveals nothing extra. */
function describe(error) {
  switch (error?.code) {
    case "invalid_credentials":
      return "That email and password don't match. Try again or reset your password.";
    case "email_not_confirmed":
      return "Confirm your email first. Check your inbox for the link.";
    case "weak_password":
      return "That password is too easy to guess. Try a longer one.";
    case "same_password":
      return "Choose a password you haven't used here before.";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "Too many attempts. Wait a few minutes and try again.";
    default:
      return "Something went wrong. Please try again.";
  }
}

export default function AuthScreen({ recovery = false, onBack, onPrivacy }) {
  const [mode, setMode] = useState(recovery ? "recovery" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const needsEmail = mode !== "recovery";
  const needsPassword = mode !== "forgot";
  const isNewPassword = mode === "signup" || mode === "recovery";

  function switchTo(next) {
    setMode(next);
    setPassword("");
    setError("");
    setNotice("");
  }

  async function run(action) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { error: failure } = await action();
      if (failure) setError(describe(failure));
      return !failure;
    } catch {
      setError("Couldn't reach the sign-in service. Check your connection.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (isNewPassword && password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    const here = window.location.origin;
    if (mode === "signin") {
      await run(() => supabase.auth.signInWithPassword({ email, password }));
    } else if (mode === "signup") {
      const ok = await run(() =>
        supabase.auth.signUp({ email, password, options: { emailRedirectTo: here } })
      );
      // Same words whether or not the address was already registered.
      if (ok) setNotice("Check your inbox for a link to confirm your email, then sign in.");
    } else if (mode === "forgot") {
      const ok = await run(() => supabase.auth.resetPasswordForEmail(email, { redirectTo: here }));
      if (ok) setNotice("If that email has an account, a reset link is on its way.");
    } else {
      await run(() => supabase.auth.updateUser({ password }));
    }
  }

  const google = () =>
    run(() =>
      supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin },
      })
    );

  return (
    <div className="panel auth-panel">
      {onBack && (
        <button className="back-link" onClick={onBack}>
          Back
        </button>
      )}
      <h1>{COPY[mode].title}</h1>

      {(mode === "signin" || mode === "signup") && (
        <>
          <button className="button button-plain auth-google" type="button" onClick={google} disabled={busy}>
            Continue with Google
          </button>
          <div className="auth-divider">or use your email</div>
        </>
      )}

      <form className="auth-form" onSubmit={submit}>
        {needsEmail && (
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        )}
        {needsPassword && (
          <label>
            Password
            <input
              type="password"
              autoComplete={isNewPassword ? "new-password" : "current-password"}
              required
              maxLength={72}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {isNewPassword && <small>At least {MIN_PASSWORD} characters.</small>}
          </label>
        )}
        {error && (
          <p className="auth-message auth-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="auth-message auth-notice" role="status">
            {notice}
          </p>
        )}
        <button className="button button-primary" type="submit" disabled={busy}>
          {busy ? "One moment…" : COPY[mode].button}
        </button>
      </form>

      <div className="auth-links">
        {mode === "signin" && (
          <>
            <button onClick={() => switchTo("signup")}>Create an account</button>
            <button onClick={() => switchTo("forgot")}>Forgot password?</button>
          </>
        )}
        {(mode === "signup" || mode === "forgot") && (
          <button onClick={() => switchTo("signin")}>I already have an account</button>
        )}
        <button onClick={onPrivacy}>Privacy</button>
      </div>
    </div>
  );
}
