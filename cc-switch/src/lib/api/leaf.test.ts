import { describe, expect, it } from "vitest";
import {
  ago,
  candidateLabel,
  clipTime,
  joinDictation,
  left,
  orchTone,
  taskSummary,
  type OrchTask,
} from "./leaf";

describe("Leaf API helpers", () => {
  it("formats candidate labels with or without model", () => {
    expect(candidateLabel({ agent: "claude", model: null })).toBe("claude");
    expect(candidateLabel({ agent: "codex", model: "gpt-5" })).toBe(
      "codex:gpt-5",
    );
  });

  it("formats relative past and future times", () => {
    const now = 10_000;
    expect(ago(null, now)).toBe("—");
    expect(ago(now - 10, now)).toBe("just now");
    expect(ago(now - 180, now)).toBe("3m ago");
    expect(ago(now - 7200, now)).toBe("2h ago");
    expect(ago(now - 172800, now)).toBe("2d ago");

    expect(left(null, now)).toBe("");
    expect(left(now - 5, now)).toBe("");
    expect(left(now + 40, now)).toBe("40s left");
    expect(left(now + 900, now)).toBe("15m left");
    expect(left(now + 7200, now)).toBe("2h left");
  });

  it("maps statuses to semantic tones", () => {
    expect(orchTone("completed")).toBe("good");
    expect(orchTone("running")).toBe("good");
    expect(orchTone("failed")).toBe("bad");
    expect(orchTone("paused")).toBe("warn");
    expect(orchTone("queued")).toBe("muted");
  });

  it("summarizes tasks by status", () => {
    const tasks = [
      { status: "completed" },
      { status: "completed" },
      { status: "running" },
    ] as OrchTask[];
    expect(taskSummary(tasks)).toEqual({
      counts: { completed: 2, running: 1 },
      done: 2,
      total: 3,
    });
  });

  it("formats recording clip time as m:ss", () => {
    expect(clipTime(0)).toBe("0:00");
    expect(clipTime(3_500)).toBe("0:03");
    expect(clipTime(65_000)).toBe("1:05");
  });

  it("joins dictation with proper spacing and capitalization", () => {
    expect(joinDictation("", "hello world")).toBe("Hello world");
    expect(joinDictation("Fix bug.", "add tests")).toBe(" Add tests");
    expect(joinDictation("Fix bug", "and add tests")).toBe(" and add tests");
    expect(joinDictation("Fix bug ", "and add tests")).toBe("and add tests");
    expect(joinDictation("Hello", "   ")).toBe("");
  });
});
