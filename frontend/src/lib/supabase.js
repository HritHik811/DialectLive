import { createClient } from "@supabase/supabase-js";

/**
 * The Supabase client, or null when sign-in isn't configured (local
 * development without an account system still works).
 *
 * The publishable key is meant to be public. What protects user data is the
 * Row Level Security in supabase/schema.sql.
 */
const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

/** A secret key in the browser would hand the whole database to every visitor. */
function isSecretKey(value) {
  if (value.startsWith("sb_secret_")) return true;
  try {
    const payload = value.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload)).role === "service_role";
  } catch {
    return false; // new-style publishable keys aren't JWTs
  }
}

if (key && isSecretKey(key)) {
  throw new Error(
    "VITE_SUPABASE_PUBLISHABLE_KEY holds a SECRET key. Use the publishable key and rotate the secret one."
  );
}

export const supabase =
  url && key ? createClient(url, key, { auth: { flowType: "pkce" } }) : null;

export const authEnabled = supabase !== null;

/** A fresh access token (refreshed when close to expiry), or null. */
export async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
