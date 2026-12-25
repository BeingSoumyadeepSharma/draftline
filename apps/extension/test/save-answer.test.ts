/**
 * Tests for saving an answer from one application for the next ones.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_PROFILE, type Answer } from "@draftline/shared";
import { matchField, type MatchData } from "../src/match";
import { isUnsavedOnPage, mentionsCompany, planSave } from "../src/save-answer";
import type { FieldDescriptor } from "../src/types";

const entry = (question: string, answer = "", category: Answer["category"] = "general"): Answer => ({
  id: question,
  question,
  answer,
  category,
});
const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  key: label,
  label,
  kind: "text",
  required: false,
  options: [],
  currentValue: "",
  ...extra,
});
const data = (answers: Answer[]): MatchData => ({
  profile: EMPTY_PROFILE,
  answers,
  resumeName: null,
});

describe("planSave", () => {
  it("adds a question that has no entry yet", () => {
    expect(planSave("Favourite editor?", " Vim ", [])).toEqual({
      id: null,
      input: { question: "Favourite editor?", answer: "Vim", category: "general" },
    });
  });

  it("fills the blank starter entry on the same topic, so matching finds it", () => {
    const answers = [entry("What is your notice period or earliest start date?", "", "logistics")];
    const label = "When can you start?";
    const { id, input } = planSave(label, "In a month", answers);
    expect(id).toBe(answers[0]!.id);
    expect(input).toMatchObject({ question: answers[0]!.question, category: "logistics" });
    expect(matchField(field(label), data([{ id: id!, ...input }]))).toMatchObject({
      status: "ready",
      value: "In a month",
    });
  });

  it.each([
    ["What are your salary expectations?", "compensation"],
    ["Do you require sponsorship?", "work_authorization"],
    ["What is your citizenship?", "work_authorization"],
    ["What are your pronouns?", "demographics"],
  ])("keeps %s in a category the AI never sees", (label, category) => {
    expect(planSave(label, "x", []).input.category).toBe(category);
  });
});

describe("what can be saved", () => {
  it("offers unanswered questions, but not consent boxes, files or mixed topics", () => {
    const canSave = (f: FieldDescriptor) => {
      const decision = matchField(f, data([]));
      return decision.status === "needs_you" && decision.canSave === true;
    };
    expect(canSave(field("Favourite editor?"))).toBe(true);
    expect(canSave(field("Gender"))).toBe(true);
    expect(canSave(field("I agree", { kind: "checkbox" }))).toBe(false);
    expect(canSave(field("Pick any", { kind: "checkboxes", options: ["A", "B"] }))).toBe(false);
    expect(canSave(field("Transcript", { kind: "file" }))).toBe(false);
    expect(canSave(field("Salary and notice period"))).toBe(false);
  });

  it("finds answers typed on the page that aren't saved", () => {
    const typed = field("Favourite editor?", { currentValue: "Vim" });
    expect(isUnsavedOnPage(typed, data([]))).toBe(true);
    expect(isUnsavedOnPage(typed, data([entry("Favourite editor?", "Vim")]))).toBe(false);
    expect(isUnsavedOnPage(field("Favourite editor?"), data([]))).toBe(false);
  });
});

it("notices an answer that names the company", () => {
  expect(mentionsCompany("I admire Acme's work", "Acme")).toBe(true);
  expect(mentionsCompany("I like metadata", "Meta")).toBe(false);
  expect(mentionsCompany("Anything", "")).toBe(false);
});
