// Captions from a transcript's word timings: readable cues (1-2 balanced lines, broken at sentence ends, pauses,
// clauses and length), written as SRT or WebVTT. Premiere 26.5's API can't create captions, but it imports an SRT
// as a caption track (dragged onto the timeline).

export interface Word {
  text: string;
  start: number;
  end: number;
  eos?: boolean;
}

export interface Cue {
  start: number;
  end: number;
  lines: string[];
}

export interface CaptionOptions {
  /** Characters per line. */
  maxChars: number;
  lines: 1 | 2;
  /** Seconds a cue may last, and must at least last (when the next one leaves room). */
  maxDuration: number;
  minDuration: number;
  /** A pause this long (s) between words starts a new cue. */
  gap: number;
}

export const DEFAULTS: CaptionOptions = { maxChars: 42, lines: 2, maxDuration: 6, minDuration: 1, gap: 0.6 };

/** Characters a second viewers read comfortably (broadcast guidance: 17-20). */
const READ_CPS = 20;

const FILLERS = new Set(["um", "uh", "er", "erm", "ah", "hmm", "mm", "mhm"]);
/** Repeated for emphasis, not a stutter: kept. */
const EMPHASIS = new Set(["very", "really", "so", "no", "yes", "yeah", "bye", "ha", "go", "more"]);
/** A sentence can't end on these: a period after one is a pause mid-thought. */
const LEADS_ON = new Set(["is", "are", "was", "were", "the", "a", "an", "and", "or", "but", "to", "of", "that", "would", "will", "can", "my", "your", "our", "their"]);
const key = (t: string) => t.toLowerCase().replace(/[^a-z0-9']/g, "");

/** Clean verbatim, as broadcast subtitles are: no fillers (um, uh), no stutters or restarts ("your your life",
 * "you can you can"), and no full stop where the speaker only paused mid-sentence ("I would say is." -> "is:"). */
export function clean(input: Word[]): Word[] {
  let ws = input.filter((w) => !FILLERS.has(key(w.text))).map((w) => ({ ...w }));
  // A repeated run of 1-3 words keeps its second copy (which carries on the sentence), timed from the first.
  for (let changed = true; changed; ) {
    changed = false;
    for (let n = 3; n >= 1 && !changed; n--) {
      for (let i = 0; i + 2 * n <= ws.length; i++) {
        const a = ws.slice(i, i + n).map((w) => key(w.text));
        const b = ws.slice(i + n, i + 2 * n).map((w) => key(w.text));
        if (a.join(" ") !== b.join(" ") || (n === 1 && EMPHASIS.has(a[0]))) continue;
        // "...a limited life. Life can be..." is two sentences, not a stutter.
        if (/[.?!]$/.test(ws[i + n - 1].text) && !LEADS_ON.has(a[n - 1])) continue;
        ws[i + n] = { ...ws[i + n], start: ws[i].start, text: /^[A-Z]/.test(ws[i].text) ? ws[i + n].text.replace(/^[a-z]/, (c) => c.toUpperCase()) : ws[i + n].text };
        ws.splice(i, n);
        changed = true;
        break;
      }
    }
  }
  for (const w of ws) {
    if (!/\.$/.test(w.text) || /\.\.$/.test(w.text) || !LEADS_ON.has(key(w.text))) continue;
    w.text = w.text.replace(/\.$/, /^(is|are|was|were)$/.test(key(w.text)) ? ":" : "...");
    delete w.eos;
  }
  return ws;
}

const joined = (ws: Word[]) => ws.map((w) => w.text).join(" ");
const clause = (t: string) => /[,;:—-]$/.test(t);

/** Words a line shouldn't end on (articles, prepositions, possessives). */
const WEAK = new Set(["the", "a", "an", "of", "to", "in", "on", "at", "for", "with", "by", "from", "my", "your", "his", "her", "our", "their", "its", "and", "or"]);

/** Splits text into at most two lines of at most maxChars, as even as possible, preferring a break after a comma. */
export function wrap(text: string, maxChars: number, lines: 1 | 2): string[] {
  if (text.length <= maxChars || lines === 1) return [text];
  const words = text.split(" ");
  let best: { cost: number; at: number } | null = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    const over = Math.max(0, a.length - maxChars) + Math.max(0, b.length - maxChars);
    // Even lines, a break after punctuation, and a shorter first line are better.
    const last = words[i - 1].toLowerCase();
    const cost = over * 100 + Math.abs(a.length - b.length) - (clause(a) || /[.?!]$/.test(a) ? 8 : 0) + (a.length > b.length ? 1 : 0) + (WEAK.has(last) ? 10 : 0);
    if (!best || cost < best.cost) best = { cost, at: i };
  }
  return [words.slice(0, best!.at).join(" "), words.slice(best!.at).join(" ")];
}

/** Words a new cue reads well starting with (a clause or phrase begins there). */
const OPENERS = new Set(["and", "but", "or", "so", "because", "that", "which", "who", "when", "where", "if", "while", "than", "then", "to", "for", "with", "versus", "once", "until", "unless", "after", "before", "although", "though"]);
const bare = (t: string) => t.toLowerCase().replace(/[^a-z']/g, "");
const sentenceEnd = (w: Word) => w.eos === true || /[.?!]$/.test(w.text);

function fits(ws: Word[], o: CaptionOptions): boolean {
  return wrap(joined(ws), o.maxChars, o.lines).every((l) => l.length <= o.maxChars || !l.includes(" "));
}

/** Where to end a full cue: after a clause or before a phrase opener, as full as possible; never one word alone. */
function bestBreak(cur: Word[], o: CaptionOptions): number {
  const room = o.maxChars * o.lines;
  let best = cur.length;
  let score = -Infinity;
  for (let k = Math.min(2, cur.length); k <= cur.length; k++) {
    const head = cur.slice(0, k);
    const tail = cur.slice(k);
    if (!fits(head, o)) break;
    let sc = joined(head).length / room;
    if (clause(head[k - 1].text)) sc += 0.6;
    else if (tail.length && OPENERS.has(bare(tail[0].text))) sc += 0.45;
    if (tail.length === 1) sc -= 0.3; // a lone word carried over
    if (sc > score) {
      score = sc;
      best = k;
    }
  }
  return best;
}

export function cues(words: Word[], o: CaptionOptions = DEFAULTS): Cue[] {
  const room = o.maxChars * o.lines;
  let groups: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    if (!w.text.trim()) continue;
    if (cur.length) {
      const prev = cur[cur.length - 1];
      if (sentenceEnd(prev) || w.start - prev.end >= o.gap || (clause(prev.text) && joined(cur).length >= room * 0.5)) {
        groups.push(cur);
        cur = [];
      } else if (!fits([...cur, w], o) || w.end - cur[0].start > o.maxDuration) {
        // Full: end the cue at its best break, carry the rest into the next.
        const k = bestBreak(cur, o);
        groups.push(cur.slice(0, k));
        cur = cur.slice(k);
      }
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  // Fragments (one word, or under minDuration) join a neighbour they fit with, the nearer one first.
  const short = (g: Word[]) => g.length === 1 || g[g.length - 1].end - g[0].start < o.minDuration * 0.8;
  const joinable = (a: Word[], b: Word[]) => b[0].start - a[a.length - 1].end < o.gap * 2.5 && fits([...a, ...b], o) && b[b.length - 1].end - a[0].start <= o.maxDuration;
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < groups.length; i++) {
      if (!short(groups[i])) continue;
      const prevGap = i > 0 ? groups[i][0].start - groups[i - 1][groups[i - 1].length - 1].end : Infinity;
      const nextGap = i + 1 < groups.length ? groups[i + 1][0].start - groups[i][groups[i].length - 1].end : Infinity;
      // The cue before, unless it ends a sentence or is clearly further away.
      const prevEnds = i > 0 && sentenceEnd(groups[i - 1][groups[i - 1].length - 1]);
      const order = !prevEnds && prevGap <= nextGap + 0.05 ? [i - 1, i + 1] : [i + 1, i - 1];
      for (const j of order) {
        if (j < 0 || j >= groups.length) continue;
        const [a, b] = j < i ? [groups[j], groups[i]] : [groups[i], groups[j]];
        if (!joinable(a, b)) continue;
        groups.splice(Math.min(i, j), 2, [...a, ...b]);
        changed = true;
        break;
      }
      if (changed) break;
    }
  }
  groups = groups.filter((g) => g.length);
  const out: Cue[] = groups.map((g) => ({ start: g[0].start, end: g[g.length - 1].end, lines: wrap(joined(g), o.maxChars, o.lines) }));
  // Hold each cue a little after its last word (and for minDuration), without running into the next. A cue too
  // fast to read (over READ_CPS characters a second) stays longer, delaying the next by at most 0.5 s.
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const next = out[i + 1];
    const spoken = c.end;
    let end = Math.max(spoken + 0.4, c.start + o.minDuration);
    if (next) {
      const readable = c.start + c.lines.join(" ").length / READ_CPS;
      if (readable > next.start - 0.05) {
        const delay = Math.min(0.5, readable + 0.05 - next.start, next.end - 0.6 - next.start);
        if (delay > 0) next.start += delay;
      }
      end = Math.min(Math.max(end, readable), next.start - 0.05);
    }
    c.end = Math.round(Math.max(end, spoken) * 1000) / 1000;
    c.start = Math.round(c.start * 1000) / 1000;
  }
  return out;
}

function stamp(s: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${sep}${p(ms % 1000, 3)}`;
}

export function toSrt(cs: Cue[]): string {
  return cs.map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${c.lines.join("\n")}\n`).join("\n");
}

export function toVtt(cs: Cue[]): string {
  return "WEBVTT\n\n" + cs.map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${c.lines.join("\n")}\n`).join("\n");
}
