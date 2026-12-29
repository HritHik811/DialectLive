import { useEffect, useState } from "react";
import { authEnabled, supabase } from "../lib/supabase.js";

/**
 * Who is signed in. `status` is one of:
 *   "off"       sign-in isn't configured on this deployment
 *   "loading"   restoring a saved session
 *   "signedOut" / "signedIn"
 *   "recovery"  arrived from a password-reset email; must choose a new password
 */
export function useAuth() {
  const [status, setStatus] = useState(authEnabled ? "loading" : "off");
  const [user, setUser] = useState(null);

  useEffect(() => {
    if (!supabase) return undefined;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      setStatus((previous) => {
        if (!session) return "signedOut";
        if (event === "PASSWORD_RECOVERY") return "recovery";
        // Token refreshes must not skip past the new-password form.
        if (previous === "recovery" && event !== "USER_UPDATED") return "recovery";
        return "signedIn";
      });
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return { status, user };
}
