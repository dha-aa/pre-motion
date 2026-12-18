// Titles and burned-in captions with any text, through Premiere's FCP XML importer: the API can't set a Premiere
// title's text (CLAUDE.md), but importing an FCP XML whose track holds "Text" generators makes native Premiere text
// graphics with that text, font, size and colour (seen live, 27.0, Malayalam too with a font that has it). Pure: the
// layout and the XML; tools/media.ts imports it and nests the sequence it makes.
//
// Calibrated live (27.0, Helvetica-Bold, 2026-12-18): the XML size is relative to the frame height, a capital letter
// is about 0.0016 x height px per unit (1080x1920: size 20 -> 61 px; 1920x1080: 36 px); the origin's vert places the
// LAST line's baseline at height/2 + vert x height (lines stack upward from it); horiz is not exact (0.25 moved the
// text 22% of the width), so text is centred (alignment 2, exact); a line break is a carriage return (&#13;; a line
// feed is not one); a line step is about 1.3 capitals.

export interface TitleStyle {
  /** PostScript font name; it must have the text's script (Malayalam: e.g. NotoSansMalayalam-Bold). */
  font: string;
  /** Font size as % of the frame's short side (the guide: titles 10-18, captions 4.5-6). */
  size: number;
  /** [r, g, b] 0-1. */
  color: [number, number, number];
  /** Where the LAST line's baseline sits, 0 = top of the frame, 1 = bottom. */
  y: number;
}

export interface TitleItem {
  lines: string[];
  start: number;
  end: number;
  style: TitleStyle;
}

export interface Frame {
  width: number;
  height: number;
  fps: number;
}

/** A capital letter's height in px for a size in % of the short side (Helvetica-like: capitals are ~0.72 em). */
export const capPx = (size: number, f: Frame) => (size / 100) * Math.min(f.width, f.height) * 0.72;

/** The XML's font size for a size in % of the short side (calibrated: capital = 0.0016 x height x XML size). */
export const xmlSize = (size: number, f: Frame) => Math.round((capPx(size, f) / (0.0016 * f.height)) * 10) / 10;

/** Characters that fit on a line, 90% of the width, an average character being ~0.6 em wide (bold sans). */
export const charsPerLine = (size: number, f: Frame) => Math.max(8, Math.floor((0.9 * f.width) / (0.6 * (size / 100) * Math.min(f.width, f.height))));

/** Where text goes by default: captions low but above vertical apps' UI (the bottom 20%), titles centred. */
export function defaultY(kind: "captions" | "titles", f: Frame, lines: number, size: number): number {
  if (kind === "captions") return f.height > f.width ? 0.72 : 0.88;
  // the block's middle on the frame's middle: the last baseline sits half the block below it
  const step = (1.3 * capPx(size, f)) / f.height;
  return 0.5 + (capPx(size, f) / f.height + (lines - 1) * step) / 2;
}

/** Named positions for the last line's baseline, as y. */
export function positionY(position: "top" | "middle" | "bottom" | "lower_third", kind: "captions" | "titles", f: Frame, lines: number, size: number): number {
  const vertical = f.height > f.width;
  const step = (1.3 * capPx(size, f)) / f.height;
  if (position === "top") return (vertical ? 0.16 : 0.12) + capPx(size, f) / f.height + (lines - 1) * step;
  if (position === "bottom") return vertical ? 0.72 : 0.88;
  if (position === "lower_third") return vertical ? 0.66 : 0.8;
  return defaultY(kind === "captions" ? "titles" : kind, f, lines, size);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** FCP XML's rate: an integer timebase, NTSC for 23.976 / 29.97 / 59.94. */
function rate(fps: number): { timebase: number; ntsc: boolean } {
  const timebase = Math.round(fps);
  return { timebase, ntsc: Math.abs(fps - timebase) > 0.01 };
}

/** An FCP XML (xmeml 4) sequence of the frame's size and rate, one Text generator per item on one track. */
export function titlesXml(name: string, f: Frame, items: TitleItem[]): string {
  const { timebase, ntsc } = rate(f.fps);
  const fr = (s: number) => Math.round(s * f.fps);
  const rateXml = `<rate><timebase>${timebase}</timebase><ntsc>${ntsc ? "TRUE" : "FALSE"}</ntsc></rate>`;
  const end = items.reduce((m, it) => Math.max(m, fr(it.end)), 0);
  const gens = items.map((it, i) => {
    const [s, e] = [fr(it.start), Math.max(fr(it.start) + 1, fr(it.end))];
    const text = it.lines.map(esc).join("&#13;");
    const c = it.style.color.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
    return `
<generatoritem id="title${i + 1}"><name>${esc(it.lines.join(" ")).slice(0, 120)}</name><duration>${e - s}</duration>${rateXml}
<start>${s}</start><end>${e}</end><in>0</in><out>${e - s}</out><enabled>TRUE</enabled>
<effect><name>Text</name><effectid>Text</effectid><effectcategory>Text</effectcategory><effecttype>generator</effecttype><mediatype>video</mediatype>
<parameter><parameterid>str</parameterid><name>Text</name><value>${text}</value></parameter>
<parameter><parameterid>fontname</parameterid><name>Font</name><value>${esc(it.style.font)}</value></parameter>
<parameter><parameterid>fontsize</parameterid><name>Size</name><value>${xmlSize(it.style.size, f)}</value></parameter>
<parameter><parameterid>fontcolor</parameterid><name>Font Color</name><value><alpha>255</alpha><red>${c[0]}</red><green>${c[1]}</green><blue>${c[2]}</blue></value></parameter>
<parameter><parameterid>align</parameterid><name>Alignment</name><value>2</value></parameter>
<parameter><parameterid>origin</parameterid><name>Origin</name><value><horiz>0</horiz><vert>${Math.round((it.style.y - 0.5) * 10000) / 10000}</vert></value></parameter>
</effect></generatoritem>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4"><sequence id="titles"><name>${esc(name)}</name><duration>${end}</duration>${rateXml}
<media><video><format><samplecharacteristics><width>${f.width}</width><height>${f.height}</height></samplecharacteristics></format>
<track>${gens.join("")}</track></video></media></sequence></xmeml>
`;
}
