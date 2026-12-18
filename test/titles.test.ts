// Titles as FCP XML (Premiere imports it as native text graphics): sizes and positions from the live calibration
// (27.0), frames at the sequence's rate, text escaped, line breaks as carriage returns.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { capPx, charsPerLine, positionY, titlesXml, xmlSize } from "../src/titles.ts";

const vertical = { width: 1080, height: 1920, fps: 30 };
const wide = { width: 1920, height: 1080, fps: 29.97 };

test("sizes: % of the short side, to the XML's height-relative size (calibrated: capital = 0.0016 x height x size)", () => {
  // 5% of 1080 = 54 px font, capital ~39 px
  assert.equal(Math.round(capPx(5, vertical)), 39);
  assert.equal(xmlSize(5, vertical), 12.7);
  // the same look on 16:9 needs a bigger XML size (the frame is shorter)
  assert.equal(xmlSize(5, wide), 22.5);
  // calibration point: XML 20 on 1080x1920 gave 61 px capitals
  assert.ok(Math.abs(0.0016 * 1920 * 20 - 61) < 1.5);
  assert.equal(charsPerLine(5, vertical), 30, "about 30 characters for vertical captions");
  assert.equal(charsPerLine(5, wide), 53);
});

test("positions: the last line's baseline; captions above vertical apps' UI; titles centred as a block", () => {
  assert.equal(positionY("bottom", "captions", vertical, 2, 5), 0.72);
  assert.equal(positionY("bottom", "captions", wide, 1, 5), 0.88);
  const one = positionY("middle", "titles", vertical, 1, 12);
  const two = positionY("middle", "titles", vertical, 2, 12);
  assert.ok(one > 0.5 && two > one, "a taller block's last baseline sits lower");
  assert.ok(positionY("top", "titles", vertical, 1, 12) < 0.3);
});

test("xml: one Text generator per item at the sequence's frames; escaped; carriage returns between lines; NTSC rates", () => {
  const xml = titlesXml("Captions - A & B", wide, [
    { lines: ["Fish & <chips>", "second line"], start: 1, end: 2.5, style: { font: "Helvetica-Bold", size: 5, color: [1, 0.5, 0], y: 0.88 } },
    { lines: ["മലയാളം"], start: 3, end: 3, style: { font: "NotoSansMalayalam-Bold", size: 5, color: [1, 1, 1], y: 0.5 } },
  ]);
  assert.match(xml, /<name>Captions - A &amp; B<\/name>/);
  assert.match(xml, /<timebase>30<\/timebase><ntsc>TRUE<\/ntsc>/);
  assert.match(xml, /<value>Fish &amp; &lt;chips&gt;&#13;second line<\/value>/);
  assert.match(xml, /<start>30<\/start><end>75<\/end>/);
  assert.match(xml, /<start>90<\/start><end>91<\/end>/, "a zero-length item still lasts a frame");
  assert.match(xml, /<red>255<\/red><green>128<\/green><blue>0<\/blue>/);
  assert.match(xml, /<horiz>0<\/horiz><vert>0.38<\/vert>/);
  assert.match(xml, /<value>NotoSansMalayalam-Bold<\/value>/);
  assert.match(xml, /<width>1920<\/width><height>1080<\/height>/);
  assert.equal(xml.match(/<generatoritem /g)?.length, 2);
});
