/**
 * Turns a session transcript into a study recap: every correction, the
 * patterns they fall into, and the slang the AI used.
 *
 * Kept out of the component so the aggregation is plain, testable data work.
 */

export const CATEGORY_LABELS = {
  gender: "Gender",
  agreement: "Agreement",
  tense: "Tense",
  conjugation: "Conjugation",
  word_order: "Word order",
  preposition: "Preposition",
  article: "Article",
  plural: "Plural",
  case: "Case",
  vocabulary: "Word choice",
  politeness: "Politeness",
  pronunciation: "Pronunciation",
  other: "Other",
};

/** A category seen this many times or more counts as a recurring pattern. */
const RECURRING_THRESHOLD = 2;

export function categoryLabel(category) {
  return CATEGORY_LABELS[category] || category || "Other";
}

export function buildRecap(transcript) {
  const corrections = [];
  const slangByTerm = new Map();
  let userTurns = 0;
  let aiTurns = 0;
  let turnsWithErrors = 0;

  for (const turn of transcript) {
    if (turn.role === "user") {
      userTurns += 1;
      const feedback = turn.feedback;
      if (!feedback || !feedback.hadErrors) continue;

      turnsWithErrors += 1;
      const list = feedback.corrections ?? [];

      if (list.length > 0) {
        for (const correction of list) {
          corrections.push({
            original: correction.original,
            correction: correction.correction,
            explanation: correction.explanation || "",
            category: correction.category || "other",
            said: turn.text,
          });
        }
      } else if (
        feedback.correctedText &&
        feedback.correctedText.trim() !== turn.text.trim()
      ) {
        // The model returned only a rewritten sentence (no structured list).
        // Keep it as a single whole-sentence correction rather than dropping it.
        corrections.push({
          original: turn.text,
          correction: feedback.correctedText,
          explanation: feedback.errorNotes || "",
          category: "other",
          said: turn.text,
        });
      }
      continue;
    }

    aiTurns += 1;
    for (const entry of turn.slangUsed ?? []) {
      if (!entry.term) continue;
      const key = entry.term.toLowerCase();
      const existing = slangByTerm.get(key);
      if (existing) {
        existing.count += 1;
        // A later mention may describe the term more fully than the first did.
        if (!existing.meaning) existing.meaning = entry.meaning || "";
        if (!existing.literal) existing.literal = entry.literal || "";
        if (!existing.usageNote) existing.usageNote = entry.usage_note || "";
      } else {
        slangByTerm.set(key, {
          term: entry.term,
          meaning: entry.meaning || "",
          literal: entry.literal || "",
          usageNote: entry.usage_note || "",
          count: 1,
        });
      }
    }
  }

  const countByCategory = new Map();
  for (const correction of corrections) {
    countByCategory.set(
      correction.category,
      (countByCategory.get(correction.category) ?? 0) + 1
    );
  }

  const patterns = [...countByCategory.entries()]
    .map(([category, count]) => ({
      category,
      label: categoryLabel(category),
      count,
      examples: corrections.filter((c) => c.category === category).slice(0, 3),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const cleanTurns = Math.max(0, userTurns - turnsWithErrors);

  return {
    userTurns,
    aiTurns,
    turnsWithErrors,
    cleanTurns,
    accuracy: userTurns > 0 ? Math.round((cleanTurns / userTurns) * 100) : null,
    corrections,
    patterns,
    recurring: patterns.filter((pattern) => pattern.count >= RECURRING_THRESHOLD),
    slang: [...slangByTerm.values()].sort(
      (a, b) => b.count - a.count || a.term.localeCompare(b.term)
    ),
  };
}

export function recapToJson(recap, meta) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      session: meta,
      summary: {
        userTurns: recap.userTurns,
        aiTurns: recap.aiTurns,
        turnsWithErrors: recap.turnsWithErrors,
        cleanTurns: recap.cleanTurns,
        accuracyPercent: recap.accuracy,
      },
      recurringPatterns: recap.recurring.map(({ category, label, count }) => ({
        category,
        label,
        count,
      })),
      corrections: recap.corrections,
      slang: recap.slang,
    },
    null,
    2
  );
}

export function recapToMarkdown(recap, meta) {
  const lines = [];
  const subtitle = [meta.dialectLabel, meta.languageName].filter(Boolean).join(" ");

  lines.push("# DialectLive session recap", "");
  lines.push(
    `**${subtitle}** · ${meta.scenarioLabel}${
      meta.proficiencyLabel ? ` · level ${meta.proficiencyLabel}` : ""
    }`
  );
  lines.push(`_${new Date().toLocaleString()}_`, "");

  lines.push(
    `- You spoke **${recap.userTurns}** turn${recap.userTurns === 1 ? "" : "s"}` +
      (recap.accuracy !== null
        ? `, **${recap.cleanTurns}** with nothing to fix (${recap.accuracy}%).`
        : ".")
  );
  lines.push(`- **${recap.corrections.length}** correction(s) in total.`);
  lines.push(`- **${recap.slang.length}** slang term(s) heard.`, "");

  if (recap.recurring.length > 0) {
    lines.push("## Worth drilling", "");
    lines.push("These came up more than once:", "");
    for (const pattern of recap.recurring) {
      lines.push(`- **${pattern.label}** — ${pattern.count}×`);
      for (const example of pattern.examples) {
        lines.push(`  - "${example.original}" → "${example.correction}"`);
      }
    }
    lines.push("");
  }

  if (recap.corrections.length > 0) {
    lines.push("## Every correction", "");
    recap.corrections.forEach((correction, i) => {
      lines.push(`${i + 1}. "${correction.original}" → **"${correction.correction}"**`);
      const detail = [categoryLabel(correction.category), correction.explanation]
        .filter(Boolean)
        .join(" — ");
      if (detail) lines.push(`   ${detail}`);
    });
    lines.push("");
  } else {
    lines.push("## Every correction", "", "Nothing to correct — nicely done.", "");
  }

  if (recap.slang.length > 0) {
    lines.push("## Slang you heard", "");
    for (const entry of recap.slang) {
      const parts = [`- **${entry.term}**`];
      if (entry.meaning) parts.push(`— ${entry.meaning}`);
      if (entry.literal) parts.push(`(literally: "${entry.literal}")`);
      if (entry.count > 1) parts.push(`· heard ${entry.count}×`);
      lines.push(parts.join(" "));
      if (entry.usageNote) lines.push(`  - ${entry.usageNote}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/** Build a filesystem-safe filename stem for the exports. */
export function recapFilename(meta, extension) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const slug = `${meta.languageName || "session"}-${meta.scenarioLabel || ""}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `dialectlive-${slug || "session"}-${stamp}.${extension}`;
}

export function downloadText(filename, text, mimeType) {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoking immediately can cancel the download in some browsers; a tick is enough.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
