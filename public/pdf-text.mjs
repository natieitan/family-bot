// Turns a PDF that has a text layer into plain Hebrew text, in the browser, with no model.
//
// Why this exists: every ready-made extractor we tried scrambles Hebrew lines (D14), because a PDF
// stores text in the order it is painted, left to right, and not in the order it is read. pdf.js
// gives each word with its position on the page, so the reading order can be rebuilt from geometry:
// words are sorted right to left along a line, number runs are put back in logical order, and
// tables are read cell by cell instead of line by line. Nothing leaves the device.
//
// The rules below are heuristics tuned on real documents. Where one of them had to guess, the
// result carries a warning for the owner, who reads the text before saving it (D10).

const PDFJS = "./vendor/pdfjs/pdf.min.mjs";
const PDFJS_WORKER = "./vendor/pdfjs/pdf.worker.min.mjs";

const HEBREW = /[\u0590-\u05FF]/;
const LATIN = /[A-Za-z]/;
// Direction marks and other zero-width characters. They must never reach the stored text:
// the model and the page treat documents as plain visible characters only.
const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
// Characters pdf.js emits when a font has no usable mapping to Unicode.
const UNDECODED = /[\uFFFD\uE000-\uF8FF]/;
const MIRRORED = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };
// One number as the bidi algorithm sees it: digits, single separators between digits (08:00,
// 2.5, 054-1234567, 31/12/2026) and currency or percent signs touching it. Such a run is always
// painted left to right and must stay in that order.
const NUMBER = /[#$%₪°€£]*\d+(?:[.,:/+\-]\d+)*[#$%₪°€£]*/y;

// Family documents are a few pages; these only stop a file that would tie up the page.
const MAX_PAGES = 200;
const MAX_MS = 60000;

const WARN = {
  tooLong: (max) => `הקובץ ארוך מאוד: נקראו רק ${max} העמודים הראשונים`,
  noText: (n) => `בעמוד ${n} אין טקסט, כנראה סריקה: צריך להקליד אותו`,
  undecoded: (n) => `בעמוד ${n} יש תווים שלא פוענחו: כדאי להשוות את העמוד למקור`,
  rotated: (n) => `בעמוד ${n} יש טקסט מסובב, והוא עלול להופיע במקום הלא נכון`,
  columns: (n) => `בעמוד ${n} יש טבלה שהעמודות שלה לא הופרדו בבירור: כדאי להשוות אותה למקור`,
  grid: (n) => `בעמוד ${n} יש טבלה עם כותרות: כדאי לבדוק שכל תא נמצא תחת הכותרת הנכונה`,
  range: (n) => `בעמוד ${n} יש טווח מספרים עם קו מפריד: כדאי לבדוק שהסדר בו נכון`,
};

/**
 * @param {ArrayBuffer} data the PDF file
 * @returns {Promise<{ text: string, pages: number, warnings: string[] }>}
 * Throws what pdf.js throws for a file it cannot open (not a PDF, damaged, or password-protected).
 */
export async function pdfToText(data) {
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(PDFJS_WORKER, import.meta.url).href;
  // Text only: no font faces, no image decoders (WebAssembly), nothing fetched besides the worker.
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useWasm: false, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, isOffscreenCanvasSupported: false, isEvalSupported: false, verbosity: 0 });
  // A damaged or hostile file must not hang the owner's page: the job is stopped after a while.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    task.destroy();
  }, MAX_MS);
  try {
    const doc = await task.promise;
    const warnings = new Set();
    const pages = [];
    const count = Math.min(doc.numPages, MAX_PAGES);
    if (doc.numPages > MAX_PAGES) warnings.add(WARN.tooLong(MAX_PAGES));
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(readLines(readItems(content.items, n, warnings), n, warnings));
      page.cleanup();
    }
    const footer = hasRunningFooter(pages);
    const parts = pages.map((lines, i) => {
      if (!lines.length) {
        warnings.add(WARN.noText(i + 1));
        return "";
      }
      return layoutPage(footer ? lines.slice(0, -1) : lines, i + 1, warnings);
    });
    const text = parts.length === 1 ? parts[0] : parts.map((t, i) => `=== עמוד ${i + 1} ===\n${t}`).join("\n\n");
    return { text: text.replace(INVISIBLE, "").trim(), pages: doc.numPages, warnings: [...warnings] };
  } catch (err) {
    throw timedOut ? new Error("timeout") : err;
  } finally {
    clearTimeout(timer);
    await task.destroy();
  }
}

// ---------------------------------------------------------------------------------------------
// Items: one word or number run, with its box on the page
// ---------------------------------------------------------------------------------------------

/** Keeps the visible pdf.js items as { s, x, y, w, h }: text, left edge, baseline, width, height. */
function readItems(items, pageNo, warnings) {
  const out = [];
  for (const item of items) {
    const s = (item.str ?? "").replace(INVISIBLE, "");
    if (!s.trim()) continue;
    const [a, b, c, , x, y] = item.transform;
    if (Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(c) > 0.01 * Math.abs(a)) warnings.add(WARN.rotated(pageNo));
    if (UNDECODED.test(s)) warnings.add(WARN.undecoded(pageNo));
    out.push({ s, x: round2(x), y: round2(y), w: round2(item.width), h: round2(item.height) });
  }
  return out;
}

const round2 = (v) => Math.round(v * 100) / 100;
const mirror = (t) => t.replace(/[()[\]{}<>]/g, (ch) => MIRRORED[ch]);
const reversed = (t) => [...t].reverse().join("");

/**
 * Puts one item's characters in reading order.
 * pdf.js already returns an item that contains Hebrew letters in reading order. An item without
 * Hebrew (a number, punctuation, a Latin word) is returned as painted, left to right, although on
 * a Hebrew line the punctuation around it is read right to left. So "08:00-" (painted) is "-08:00"
 * (read: "ל-08:00"), and ".16:30" is "16:30.".
 */
function logicalOrder(s, onRange) {
  if (HEBREW.test(s)) return s;
  if (LATIN.test(s)) {
    // A Latin run reads left to right as painted; only punctuation outside it changes sides.
    const [, before, run, after] = s.match(/^([^0-9A-Za-z]*)(.*?)([^0-9A-Za-z]*)$/s);
    return mirror(reversed(after)) + run + mirror(reversed(before));
  }
  // Numbers keep their digits in order; the numbers and the signs between them read right to
  // left. This is what turns the painted "08:00–07:00" back into "07:00–08:00".
  const tokens = [];
  let numbers = 0;
  for (let i = 0; i < s.length; ) {
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(s);
    if (m) {
      tokens.push(m[0]);
      numbers++;
      i += m[0].length;
    } else {
      tokens.push(mirror(s[i]));
      i++;
    }
  }
  if (numbers > 1) onRange();
  return tokens.reverse().join("");
}

// ---------------------------------------------------------------------------------------------
// Lines and segments
// ---------------------------------------------------------------------------------------------

/**
 * Groups items into lines (same baseline), orders each line right to left, and cuts it into
 * segments wherever the horizontal gap is wider than a word space. A plain line is one segment;
 * a table row or a side-by-side list gives one segment per column.
 * Returns lines top to bottom: { y, h, segs: [{ text, right, left, y, h }] }.
 */
function readLines(items, pageNo, warnings) {
  const sorted = [...items].sort((p, q) => q.y - p.y || q.x - p.x);
  const lines = [];
  for (const item of sorted) {
    // Same line when the baselines differ by less than half the taller text.
    const line = lines.find((l) => Math.abs(l.y - item.y) < 0.45 * Math.max(item.h, l.h));
    if (line) line.items.push(item);
    else lines.push({ y: item.y, h: item.h, items: [item] });
  }
  lines.sort((p, q) => q.y - p.y);
  const onRange = () => warnings.add(WARN.range(pageNo));
  for (const line of lines) {
    line.items.sort((p, q) => q.x + q.w - (p.x + p.w));
    keepLatinPhrasesTogether(line);
    line.segs = [];
    let seg = null;
    for (const item of line.items) {
      const right = item.x + item.w;
      const text = logicalOrder(item.s, onRange);
      const gap = seg ? seg.left - right : 0;
      // A gap wider than 0.9 of the text height is a column gap, not a space between words.
      if (seg && gap <= 0.9 * line.h) {
        // Items that touch are one word ("ל" + "-08:00"); a visible gap is a space.
        seg.text += (gap > 0.12 * line.h ? " " : "") + text;
        seg.left = item.x;
      } else {
        seg = { text, right, left: item.x, y: line.y, h: line.h };
        line.segs.push(seg);
      }
    }
    delete line.items;
  }
  return lines;
}

/**
 * Several Latin words in a row ("Google Maps") read left to right even on a Hebrew line, so the
 * right-to-left sort would turn them around. Neighbouring Latin items are merged into one item,
 * in left-to-right order.
 */
function keepLatinPhrasesTogether(line) {
  const isLatin = (item) => !HEBREW.test(item.s) && LATIN.test(item.s);
  for (let i = 0; i < line.items.length; i++) {
    let j = i;
    while (j < line.items.length && isLatin(line.items[j]) && (j === i || line.items[j - 1].x - (line.items[j].x + line.items[j].w) < 0.9 * line.h)) j++;
    if (j - i < 2) continue;
    const run = line.items.slice(i, j);
    const leftmost = run[run.length - 1];
    const phrase = { ...leftmost, s: run.reverse().map((t) => t.s).join(" "), w: run[run.length - 1].x + run[run.length - 1].w - leftmost.x };
    line.items.splice(i, j - i, phrase);
  }
}

/**
 * A footer that repeats on every page ("... · page 2 of 5") is not content. It is dropped when the
 * last line of every page is the same once digits are ignored.
 */
function hasRunningFooter(pages) {
  if (pages.length < 2 || pages.some((lines) => !lines.length)) return false;
  const key = (lines) => lines[lines.length - 1].segs.map((s) => s.text).join("|").replace(/\d+/g, "#");
  return pages.every((lines) => key(lines) === key(pages[0]));
}

// ---------------------------------------------------------------------------------------------
// Page layout: paragraphs and tables
// ---------------------------------------------------------------------------------------------

const width = (seg) => seg.right - seg.left;
/** How much two boxes share horizontally; negative is the gap between them. */
const overlap = (p, q) => Math.min(p.right, q.right) - Math.max(p.left, q.left);

/**
 * Walks the lines of a page top to bottom. Runs of single-segment lines are paragraphs. A line
 * with two or more segments starts a table region, which grows downwards while the lines still
 * fit its columns; the region is then read by emitTable.
 */
function layoutPage(lines, pageNo, warnings) {
  const out = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) out.push(joinWrapped(paragraph, Math.max(...paragraph.map(width))).replaceAll(" / ", "\n"));
    paragraph = [];
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (line.segs.length < 2) {
      const seg = line.segs[0];
      // A vertical gap of about two lines ends the paragraph.
      if (paragraph.length && paragraph[paragraph.length - 1].y - seg.y > 1.9 * seg.h) flush();
      paragraph.push(seg);
      i++;
      continue;
    }
    flush();
    const end = tableEnd(lines, i);
    emitTable(lines.slice(i, end), out, pageNo, warnings);
    i = end;
  }
  flush();
  return out.join("\n");
}

/**
 * Finds where the table that starts at lines[start] ends. Column ranges are learned as lines are
 * added; the table ends at the first line that cannot belong to those columns.
 */
function tableEnd(lines, start) {
  // Columns right to left: { right, left, n } where n counts the segments seen in the column.
  let cols = lines[start].segs.map((s) => ({ right: s.right, left: s.left, n: 1 }));
  let j = start + 1;
  for (; j < lines.length; j++) {
    const line = lines[j];
    const only = line.segs.length === 1 ? line.segs[0] : null;
    // Far below the previous line: something else begins.
    if (lines[j - 1].y - line.y > 4 * line.h) break;
    // A segment lying across two established columns is running text, not a cell.
    if (line.segs.some((s) => cols.filter((c) => c.n >= 2 && overlap(c, s) > 0).length >= 2)) break;
    if (only && cols.length > 1) {
      const bodyRight = cols[1].right;
      // A lone line that starts right of the body column and runs past the label column is a heading.
      if (only.right > bodyRight + 0.8 * line.h && only.left < cols[0].left - 0.8 * line.h) break;
      if (only.right >= cols[0].right - 1 && width(only) > 1.5 * width(cols[0]) && only.left < bodyRight) break;
    }
    // A lone line outside every column does not belong to the table.
    if (only && !cols.some((c) => overlap(c, only) > 0)) break;
    for (const seg of line.segs) {
      // Columns closer than half a text height are one column (list numbers of different sizes).
      const hits = cols.filter((c) => overlap(c, seg) > -0.5 * seg.h);
      if (!hits.length) {
        cols.push({ right: seg.right, left: seg.left, n: 1 });
        continue;
      }
      const col = hits[0];
      for (const other of hits.slice(1)) {
        col.right = Math.max(col.right, other.right);
        col.left = Math.min(col.left, other.left);
        col.n += other.n;
        cols.splice(cols.indexOf(other), 1);
      }
      col.right = Math.max(col.right, seg.right);
      col.left = Math.min(col.left, seg.left);
      col.n++;
    }
    cols.sort((p, q) => q.right - p.right);
  }
  return j;
}

/**
 * Joins the lines of one cell or paragraph. Two lines are one wrapped sentence (joined with a
 * space) when the first word of the lower line would not have fitted at the end of the upper one
 * and the two are as close as lines in this block get. Otherwise they are separate lines of the
 * cell, joined with " / " so the reader can still see the break.
 */
function joinWrapped(segs, maxWidth) {
  const gaps = segs.slice(1).map((s, i) => segs[i].y - s.y).filter((g) => g > 0);
  const minGap = gaps.length ? Math.min(...gaps) : 0;
  let out = "";
  segs.forEach((seg, i) => {
    if (i === 0) {
      out = seg.text;
      return;
    }
    const prev = segs[i - 1];
    const firstWord = (width(seg) * (seg.text.split(" ")[0].length + 1)) / Math.max(1, seg.text.length);
    const wrapped = width(prev) + firstWord > maxWidth * 0.98 && prev.y - seg.y <= minGap * 1.06;
    out += (wrapped ? " " : " / ") + seg.text;
  });
  return out;
}

/** Groups a table's segments into columns, right to left: boxes that overlap horizontally. */
function findColumns(lines) {
  const cols = [];
  for (const seg of lines.flatMap((l) => l.segs)) {
    const hits = cols.filter((c) => overlap(c, seg) > -0.5 * seg.h);
    for (const hit of hits) cols.splice(cols.indexOf(hit), 1);
    cols.push({
      right: Math.max(seg.right, ...hits.map((h) => h.right)),
      left: Math.min(seg.left, ...hits.map((h) => h.left)),
      segs: [seg, ...hits.flatMap((h) => h.segs)],
    });
  }
  return cols.sort((p, q) => q.right - p.right);
}

/**
 * Writes one table region. Three shapes are told apart:
 *  1. a narrow first (rightmost) column of labels: every label starts a row. With a header line
 *     above, each cell becomes "[label | header] text" (a weekly grid); without one, the row is
 *     "label: cell | cell", or "3. text" for a numbered list.
 *  2. no label column, segments aligned in columns over three lines or more: lists printed side
 *     by side, read one column after the other.
 *  3. anything else: the lines as they are, cells separated by " | ".
 */
function emitTable(lines, out, pageNo, warnings) {
  const cols = findColumns(lines);
  const colOf = (seg) => cols.findIndex((c) => c.segs.includes(seg));
  const widest = cols.map((c) => Math.max(...c.segs.map(width)));
  const tableWidth = cols[0].right - cols[cols.length - 1].left;
  // Two segments of one line in the same column: two real columns were merged, so cells may be
  // glued together. The text is all there, but the owner should look.
  const merged = lines.some((l) => new Set(l.segs.map(colOf)).size < l.segs.length);
  const hasLabels = cols.length >= 2 && widest[0] < 0.25 * tableWidth;
  // (Two loose lines with gaps in them, like a colour legend, are not worth a warning.)
  if (merged && (hasLabels || lines.length >= 3)) warnings.add(WARN.columns(pageNo));
  if (!hasLabels) {
    const edge = (c) => c.segs.map((s) => s.right);
    const aligned = lines.length >= 3 && cols.every((c) => Math.max(...edge(c)) - Math.min(...edge(c)) < 2);
    if (aligned) emitSideBySideLists(cols, out);
    else {
      if (lines.length >= 3) warnings.add(WARN.columns(pageNo));
      for (const line of lines) out.push(line.segs.map((s) => s.text).join(" | "));
    }
    return;
  }

  // Rows: a label starts a row, unless it sits right under the previous label line (a label
  // that wraps, like "אחר / הצהריים"). Lines above the first label are the header.
  const blank = () => ({ cells: cols.map(() => []) });
  const rows = [];
  let header = null;
  let lastLabelY = null;
  for (const line of lines) {
    const label = line.segs.find((s) => colOf(s) === 0);
    if (label && (lastLabelY === null || lastLabelY - line.y > 1.6 * line.h)) rows.push(blank());
    else if (!rows.length) header ??= blank();
    if (label) lastLabelY = line.y;
    const target = rows.length ? rows[rows.length - 1] : header;
    for (const seg of line.segs) target.cells[colOf(seg)].push(seg);
  }
  const heads = header ? header.cells.map((cell, i) => joinWrapped(cell, widest[i])) : [];
  const isGrid = heads.slice(1).some(Boolean);
  if (isGrid) warnings.add(WARN.grid(pageNo));
  for (const row of rows) {
    const label = joinWrapped(row.cells[0], Infinity).replaceAll(" / ", " ");
    const cells = row.cells.slice(1).map((cell, i) => ({ head: heads[i + 1] ?? "", text: joinWrapped(cell, widest[i + 1]) })).filter((c) => c.text);
    if (isGrid && cells.length) for (const cell of cells) out.push(`[${label} | ${cell.head}] ${cell.text}`);
    else if (/^\d+$/.test(label)) out.push(`${label}. ${cells.map((c) => c.text).join(" | ")}`);
    else out.push(`${label}: ${cells.map((c) => c.text).join(" | ")}`);
  }
}

/**
 * Lists printed side by side: each column is read top to bottom, right column first. Lines closer
 * together than the column's usual item spacing are one wrapped item.
 */
function emitSideBySideLists(cols, out) {
  for (const col of cols) {
    const segs = [...col.segs].sort((p, q) => q.y - p.y);
    const gaps = segs.slice(1).map((s, i) => segs[i].y - s.y);
    const itemGap = Math.max(0, ...gaps);
    let item = "";
    segs.forEach((seg, i) => {
      if (i && gaps[i - 1] < 0.92 * itemGap) item += " " + seg.text;
      else {
        if (item) out.push("- " + item);
        item = seg.text;
      }
    });
    if (item) out.push("- " + item);
  }
}
