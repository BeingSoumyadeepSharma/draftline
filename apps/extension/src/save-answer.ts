/**
 * Decides how an answer given on one application is saved for the next ones.
 * Runs in the side panel; the panel sends the result to the local server.
 */
import type { Answer, AnswerCategory, AnswerInput } from "@draftline/shared";
import { intentsOf, isSensitiveQuestion } from "@draftline/shared/questions";
import { answerForIntent, matchField, normalize, type MatchData } from "./match";
import type { FieldDescriptor } from "./types";

const INTENT_CATEGORIES: Record<string, AnswerCategory> = {
  sponsorship: "work_authorization",
  work_auth: "work_authorization",
  salary: "compensation",
  gender: "demographics",
  race: "demographics",
  veteran: "demographics",
  disability: "demographics",
  notice: "logistics",
  relocate: "logistics",
  workplace: "logistics",
};

/** Sensitive questions always get a category that is kept away from the AI. */
function categoryFor(label: string): AnswerCategory {
  const known = INTENT_CATEGORIES[intentsOf(label)[0] ?? ""];
  if (known) return known;
  if (!isSensitiveQuestion(label)) return "general";
  return /citizen|visa|immigration/i.test(label) ? "work_authorization" : "demographics";
}

/**
 * The entry matchField would read for this question, if there is one. Saving
 * must update that entry: a second one on the same topic would never be used.
 */
export function savedEntryFor(label: string, answers: Answer[]): Answer | null {
  const [intent] = intentsOf(label);
  if (intent) return answerForIntent(intent, answers) ?? null;
  const same = answers.filter((a) => normalize(a.question) === normalize(label));
  return same.find((a) => a.answer.trim()) ?? same[0] ?? null;
}

/** What to send to the server: an update when id is set, otherwise a new answer. */
export function planSave(
  label: string,
  value: string,
  answers: Answer[],
): { id: string | null; input: AnswerInput } {
  const entry = savedEntryFor(label, answers);
  return {
    id: entry?.id ?? null,
    input: {
      question: entry?.question ?? label,
      answer: value.trim(),
      category: entry?.category ?? categoryFor(label),
    },
  };
}

/** True when the form already holds an answer that Draftline has none saved for. */
export const isUnsavedOnPage = (field: FieldDescriptor, data: MatchData): boolean => {
  if (!field.currentValue.trim()) return false;
  const decision = matchField({ ...field, currentValue: "" }, data);
  return decision.status === "needs_you" && decision.canSave === true;
};

/** An answer naming this company would be wrong on another company's form. */
export function mentionsCompany(value: string, company: string): boolean {
  const name = normalize(company);
  return name !== "" && ` ${normalize(value)} `.includes(` ${name} `);
}
