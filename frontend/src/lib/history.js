import { categoryLabel } from "./recap.js";
import { supabase } from "./supabase.js";

// A little under the database's own limit (see supabase/schema.sql).
const MAX_TRANSCRIPT_CHARS = 350_000;

/** Drop the oldest turns if a very long conversation wouldn't fit. */
export function fitTranscript(transcript, maxChars = MAX_TRANSCRIPT_CHARS) {
  let kept = transcript;
  while (kept.length > 1 && JSON.stringify(kept).length > maxChars) {
    kept = kept.slice(Math.ceil(kept.length / 10));
  }
  return kept;
}

export function toRow(id, transcript, meta) {
  const spoken = transcript.filter((turn) => turn.role === "user");
  return {
    id,
    language: (meta.languageName || "").slice(0, 60),
    dialect: (meta.dialectLabel || "").slice(0, 80),
    scenario: (meta.scenarioLabel || "").slice(0, 200),
    proficiency: (meta.proficiencyLabel || "").slice(0, 40),
    user_turns: spoken.length,
    clean_turns: spoken.filter((turn) => !turn.feedback?.hadErrors).length,
    transcript: fitTranscript(transcript),
  };
}

export async function saveSession(row) {
  const { error } = await supabase.from("practice_sessions").upsert(row);
  if (error) throw error;
}

export async function listSessions() {
  const { data, error } = await supabase
    .from("practice_sessions")
    .select("id, created_at, language, dialect, scenario, proficiency, user_turns, clean_turns")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return data;
}

export async function loadSession(id) {
  const { data, error } = await supabase
    .from("practice_sessions")
    .select("*")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data;
}

/** The kinds of mistake made most often across the latest sessions. */
export async function commonMistakes(limit = 30) {
  const { data, error } = await supabase
    .from("practice_sessions")
    .select("transcript")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return countMistakes(data.map((row) => row.transcript));
}

export function countMistakes(transcripts) {
  const counts = new Map();
  for (const transcript of transcripts) {
    for (const turn of transcript ?? []) {
      for (const correction of turn.feedback?.corrections ?? []) {
        const category = correction.category || "other";
        counts.set(category, (counts.get(category) ?? 0) + 1);
      }
    }
  }
  return [...counts]
    .map(([category, count]) => ({ category, label: categoryLabel(category), count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
}

export async function deleteSession(id) {
  const { error } = await supabase.from("practice_sessions").delete().eq("id", id);
  if (error) throw error;
}

export async function deleteAccount() {
  const { error } = await supabase.rpc("delete_my_account");
  if (error) throw error;
  // The account is gone, so only this browser's copy of the sign-in is left.
  await supabase.auth.signOut({ scope: "local" });
}
