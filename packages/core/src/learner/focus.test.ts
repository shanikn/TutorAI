import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import type { LectureAnchor } from "@tutorai/sdk";
import { Store } from "../db/store.ts";
import { MockLLM } from "../llm/mock.ts";
import { AnthropicLLM } from "../llm/anthropic.ts";
import { seedCourse } from "../seed.ts";
import { loadPlugin } from "../plugin-loader.ts";
import { runTool } from "../runtime.ts";
import { buildLectureFocus, focusIds, lectureCard, lectureExcerpts, windowText } from "./focus.ts";
import { planLectures, writeLecturePage } from "./weeks.ts";
import probability from "../../../../plugins/_fixtures/probability.json";
import coreGolden from "../../../../plugins/_fixtures/core-golden.json";
import tutorGolden from "../../../../plugins/core/tutor/evals/golden.json";
import tutorCode from "../../../../plugins/core/tutor/index.ts";

const SQL = await initSqlJs();

async function lecture3() {
  const store = Store.open(SQL);
  const courseId = seedCourse(store, structuredClone(probability) as Parameters<typeof seedCourse>[1]);
  await writeLecturePage({ store, llm: new MockLLM(coreGolden as Record<string, unknown>) }, courseId, 3);
  const lecture = planLectures(store, courseId).lectures.find((l) => l.n === 3)!;
  return { store, courseId, lecture };
}

describe("lecture card", () => {
  it("describes the lecture from its saved page and is byte-identical between questions (prompt cache)", async () => {
    const { store, courseId, lecture } = await lecture3();
    const a = lectureCard(store, courseId, lecture);
    const b = lectureCard(store, courseId, lecture);
    expect(a).toBe(b);
    expect(a).toMatch(/^<lecture n="3"/);
    expect(a).toContain("Steps of the lecture page:");
    expect(a).toContain("Section index");
    expect(a).toMatch(/\bS\d+\b/);
    // Small: a few thousand tokens at most, not the lecture's material.
    expect(a.length).toBeLessThan(12_000);
  });
});

describe("lecture excerpts", () => {
  it("puts the marked part's own sources first when the lecture is larger than the budget", async () => {
    const { store, courseId, lecture } = await lecture3();
    const all = lectureExcerpts(store, courseId, lecture, { question: "", action: "ask", budgetChars: 100_000 });
    expect(all.truncated).toBe(false);
    const last = all.sections.at(-1)!.id;
    const anchor: LectureAnchor = { lecture: 3, part: "step", index: 0, quote: "מרחב המדגם", citations: [last] };
    const small = lectureExcerpts(store, courseId, lecture, { anchor, question: "", action: "explain", budgetChars: 1500 });
    expect(small.sections.map((s) => s.id)).toContain(last);
    expect(small.text.length).toBeLessThanOrEqual(1500 + 400); // + section tags
  });

  it("only cites sections of the lecture", async () => {
    const { store, courseId, lecture } = await lecture3();
    const focus = buildLectureFocus(store, courseId, 3, { question: "בייס", action: "ask" });
    const own = new Set(planLectures(store, courseId).lectures.find((l) => l.n === 3)!.files.map((f) => f.source.id));
    for (const s of focus.excerpts.sections) expect(own.has(s.sourceId)).toBe(true);
    expect(focusIds(focus).size).toBeGreaterThan(0);
    void lecture;
  });

  it("cuts a long section to a window around the match, keeping its heading", () => {
    const lines = ["00:10:00", ...Array.from({ length: 200 }, (_, i) => (i === 150 ? "כאן מסבירים את נוסחת בייס בפירוט" : `שורה ${i} על נושא אחר לגמרי`))];
    const out = windowText(lines.join("\n"), "נוסחת בייס", 600);
    expect(out.length).toBeLessThan(700);
    expect(out).toContain("נוסחת בייס");
    expect(out.startsWith("00:10:00")).toBe(true);
  });
});

describe("tutor with a lecture focus", () => {
  const tutor = loadPlugin({
    dir: "core/tutor",
    manifestYaml: readFileSync(new URL("../../../../plugins/core/tutor/plugin.yaml", import.meta.url), "utf8"),
    code: tutorCode,
    golden: tutorGolden,
  });

  it("sends the card as a cached block, the excerpts and the marked part in the question, on the fast tier", async () => {
    const { store, courseId } = await lecture3();
    const llm = new MockLLM({ ...(tutorGolden as Record<string, unknown>) });
    const calls: unknown[] = [];
    const spy = { ...llm, limitsFor: undefined, object: llm.object.bind(llm), text: llm.text.bind(llm), stream: (o: never, d: (t: string) => void) => (calls.push(o), llm.stream(o, d)) };
    const anchor: LectureAnchor = { lecture: 3, part: "formula", index: 1, label: "נוסחת בייס", quote: "$P(B|A)$ ההתניה ההפוכה", tex: ["P(B|A)"], citations: [] };
    const focus = buildLectureFocus(store, courseId, 3, { anchor, question: "", action: "explain" });
    const res = await runTool(tutor, { store, llm: spy, courseId, params: { mode: "direct" }, chat: { history: [], message: "", onDelta: () => {}, focus } });
    expect(res.kind).toBe("chat");
    const opts = calls[0] as { tag: string; tier: string; blocks: { text: string; cache?: boolean }[]; cacheHistory: boolean; prompt: string; context?: string; maxTokens: number };
    expect(opts.tag).toBe("lecture-explain");
    expect(opts.tier).toBe("fast");
    expect(opts.blocks).toEqual([{ text: focus.card, cache: true }]);
    expect(opts.cacheHistory).toBe(true);
    expect(opts.context).toBeUndefined();
    expect(opts.prompt).toContain("<marked part=\"formula\"");
    expect(opts.prompt).toContain("LaTeX: P(B|A)");
    expect(opts.maxTokens).toBeLessThanOrEqual(2000);
  });
});

describe("layered blocks in the Anthropic request", () => {
  it("puts cache breakpoints after cached blocks and on the last history turn", () => {
    const llm = new AnthropicLLM("sk-test") as unknown as { common: (o: object, h: object[]) => { system: { text: string; cache_control?: object }[]; messages: { content: unknown }[] } };
    const p = llm.common(
      { system: "rules", blocks: [{ text: "card", cache: true }], cacheHistory: true, prompt: "q" },
      [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ],
    );
    expect(p.system.map((b) => [b.text, !!b.cache_control])).toEqual([
      ["rules", false],
      ["card", true],
    ]);
    expect(p.messages[0].content).toBe("a");
    expect(p.messages[1].content).toEqual([{ type: "text", text: "b", cache_control: { type: "ephemeral" } }]);
  });
});

describe("lecture threads (schema v7)", () => {
  it("are kept apart from the course tutor and found again by their reuse key", () => {
    const store = Store.open(SQL);
    const courseId = store.createCourse("c", null);
    store.createChat(courseId, [{ role: "user", content: "tutor" }]);
    const anchor: LectureAnchor = { lecture: 2, part: "step", index: 0, quote: "x", citations: [] };
    const id = store.createLectureThread(courseId, 2, anchor, [{ role: "user", content: "q" }, { role: "assistant", content: "a" }], "k1");
    expect(store.chats(courseId).map((c) => c.title)).toEqual(["tutor"]);
    expect(store.lectureThreads(courseId, 2).map((t) => [t.id, t.anchor?.quote])).toEqual([[id, "x"]]);
    expect(store.lectureThreads(courseId, 3)).toEqual([]);
    expect(store.savedAnswer(courseId, "k1")?.id).toBe(id);
    // Survives the file round trip.
    expect(Store.open(SQL, store.export()).lectureThreads(courseId, 2)).toHaveLength(1);
  });
});
