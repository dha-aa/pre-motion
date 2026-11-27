// Caption cues from word timings, and SRT / WebVTT output.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { clean, cues, DEFAULTS, toSrt, toVtt, wrap, type Word } from "../src/captions.ts";

/** Words spoken one after another, `dur` s each, from `at`. */
function said(text: string, at = 0, dur = 0.3): Word[] {
  return text.split(" ").map((t, i) => ({ text: t, start: at + i * dur, end: at + (i + 1) * dur }));
}

const opts = { ...DEFAULTS, maxChars: 32 };
const text = (cs: ReturnType<typeof cues>) => cs.map((c) => c.lines.join(" / "));

test("cues end at sentence ends and pauses; lines fit and are balanced", () => {
  const cs = cues([...said("The thing I would say is."), ...said("When you grow up, you tend to get told", 3)], opts);
  assert.deepEqual(text(cs), ["The thing I would say is.", "When you grow up, / you tend to get told"]);
  for (const c of cs) for (const l of c.lines) assert.ok(l.length <= 32, l);
  // Held 0.4 s after the last word, never into the next cue.
  assert.equal(cs[0].end, 2.2);
  assert.ok(cs[0].end < cs[1].start);
});

test("a full cue ends at a clause or before a phrase opener, not mid-phrase", () => {
  const cs = cues(said("and that is, everything around you that you call life was made up by people that were no smarter than you."), opts);
  assert.deepEqual(text(cs), ["and that is, / everything around you", "that you call life / was made up by people", "that were no smarter than you."]);
});

test("fragments join a neighbour; a long pause still splits", () => {
  // "this" alone between two pauses joins the cue before it.
  const words = [...said("shake off this,", 0), ...said("this", 1.6), ...said("erroneous notion that life is", 2.6)];
  assert.deepEqual(text(cues(words, opts)), ["shake off this, this", "erroneous notion that life is"]);
  const apart = [...said("Done."), ...said("Next thing", 5)];
  assert.equal(cues(apart, opts).length, 2, "5 s apart: separate cues");
});

test("a cue's hold stops short of the next cue", () => {
  const cs = cues([...said("I agree.", 0), ...said("We go now.", 0.65)], { ...opts, minDuration: 0.3 });
  assert.deepEqual(text(cs), ["I agree.", "We go now."]);
  assert.equal(cs[0].end, 0.6, "held to just before the next, not 0.4 s past its last word");
});

test("a cue too fast to read stays longer, delaying the next by at most 0.5 s", () => {
  // 25 characters in 0.8 s (31 a second): held to 1.25 s (20 a second); the next starts 0.5 s late, no more.
  const fast = [...said("you know, if you push in,", 0, 0.8 / 6), ...said("something will pop out the other side that you can", 0.8)];
  const cs = cues(fast, opts);
  assert.deepEqual(text(cs).length, 2);
  assert.equal(cs[0].end, 1.25);
  assert.equal(cs[1].start, 1.3);
  // Far too fast ("an awfully quick little phrase," in 0.5 s wants 1.55 s): the next, spoken from 0.5 s, moves
  // only 0.5 s.
  const faster = cues([...said("an awfully quick little phrase, said", 0, 0.1), ...said("then the next part comes along right away now", 0.6)], opts);
  assert.deepEqual([text(faster)[0], faster[1].start], ["an awfully quick little phrase,", 1]);
});

test("wrap: one line when it fits, no line ending on a weak word, one line mode", () => {
  assert.deepEqual(wrap("Short line", 32, 2), ["Short line"]);
  assert.deepEqual(wrap("that the world is the way it is and your", 32, 2), ["that the world is", "the way it is and your"]);
  assert.deepEqual(wrap("a b c", 2, 1), ["a b c"]);
});

test("clean verbatim: fillers, stutters and restarts go; repeats across sentences and for emphasis stay", () => {
  const t = (s: string) => clean(said(s)).map((w) => w.text).join(" ");
  assert.equal(t("and your your life is um just"), "and your life is just");
  assert.equal(t("that you can you can change it"), "that you can change it");
  assert.equal(t("shake off this, this erroneous notion that life is, is there"), "shake off this erroneous notion that life is there");
  assert.equal(t("You can influence it. You can. You can build"), "You can influence it. You can build");
  assert.equal(t("a very limited life. Life can be much broader"), "a very limited life. Life can be much broader");
  assert.equal(t("it is very very good"), "it is very very good");
  // A full stop on a word no sentence ends on is a pause mid-thought.
  assert.equal(t("The thing I would say is. When"), "The thing I would say is: When");
  assert.equal(t("we went to the. Shop"), "we went to the... Shop");
  // The kept copy is timed from the first, so the caption starts when the speaker does.
  assert.equal(clean(said("your your life"))[0].start, 0);
});

test("SRT and WebVTT", () => {
  const cs = [{ start: 3661.5, end: 3663, lines: ["Hello", "there."] }];
  assert.equal(toSrt(cs), "1\n01:01:01,500 --> 01:01:03,000\nHello\nthere.\n");
  assert.equal(toVtt(cs), "WEBVTT\n\n01:01:01.500 --> 01:01:03.000\nHello\nthere.\n");
});
