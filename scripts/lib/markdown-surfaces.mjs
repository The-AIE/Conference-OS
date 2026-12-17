/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { MAX_SEMANTIC_INPUT_BYTES } from "./input-bounds.mjs";
import { inlineHtmlTagEnds, markdownEscaped } from "./inline-html-tags.mjs";
import { commentEnds, indentationColumns, listItemIndent, markdownLineRecords, maskInline, referenceLineView } from "../markdown-anchor-contracts.mjs";
function stripColumns(line, columns) {
  let index = 0, used = 0;
  while (index < line.length && used < columns && /[ \t]/.test(line[index])) {
    used += line[index] === '\t' ? 4 - (used % 4) : 1;
    index += 1;
  }
  return used >= columns ? line.slice(index) : null;
}
function fenceMarker(line, base = 0) {
  const relative = stripColumns(line.replace(/\r$/, ''), base);
  if (relative == null) return null;
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(relative);
  return !match || (match[1][0] === '`' && match[2].includes('`')) ? null : { marker: match[1], base, indent: relative.indexOf(match[1]), info: match[2].trim() };
}
function isThematicBreak(line) {
  return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/.test(line);
}
function closesFence(line, fence) {
  const view = referenceLineView(line.replace(/\r$/, ''), fence.base, fence.quoteDepth);
  const relative = stripColumns(view.content, fence.base);
  if (relative == null) return false;
  const match = /^ {0,3}(`{3,}|~{3,})([ \t]*)$/.exec(relative);
  return Boolean(match && match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length);
}
function frontMatterEnd(lines) {
  if (lines[0]?.replace(/\r$/, '') !== '---') return -1;
  let metadata = false;
  for (let index = 1; index < lines.length; index += 1) {
    const body = lines[index].replace(/\r$/, '');
    if (body === '---') return metadata ? index : -1;
    if (/^[A-Za-z0-9_-]+[ \t]*:/.test(body)) metadata = true;
  }
  return -1;
}
const HTML_BLOCK_TAGS = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const HTML_BLOCK_TAG = new RegExp(`^<\/?(?:${HTML_BLOCK_TAGS})(?:[ \t/>]|$)`, 'i');
const COMPLETE_HTML_TAG = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ "'=<>`\t]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>[ \t]*$/;
const BLANK_HTML_BLOCK_END = /^[ \t]*$/;
function htmlBlockEnd(line, paragraphOpen) {
  if (!/^ {0,3}</.test(line)) return null;
  const body = line.trimStart();
  if (body.startsWith('<!--')) return { end: /-->/, comment: true };
  const raw = /^<(script|pre|style|textarea)(?:[ \t>]|$)/i.exec(body);
  if (raw) return { end: new RegExp(`</${raw[1]}>`, 'i'), attributes: /^(?:pre|textarea)$/i.test(raw[1]), code: /^(?:pre|textarea)$/i.test(raw[1]) };
  if (body.startsWith('<?')) return { end: /\?>/ };
  if (/^<![A-Z]/.test(body)) return { end: />/ };
  if (body.startsWith('<![CDATA[')) return { end: /\]\]>/ };
  if (HTML_BLOCK_TAG.test(body)) return { end: BLANK_HTML_BLOCK_END, blank: true, attributes: true };
  return !paragraphOpen && COMPLETE_HTML_TAG.test(line) ? { end: BLANK_HTML_BLOCK_END, blank: true, attributes: true } : null;
}

function renderedHtmlTags(text, states, blocks, records, diagnostics) {
  const output = Array(text.length).fill('\0');
  const tags = inlineHtmlTagEnds(text, diagnostics, records, states.map((state) => state.htmlAttributes ? state.containerPrefix ?? 0 : undefined));
  const comments = commentEnds(text, diagnostics), limits = [], rawLimits = [];
  let boundary = text.length, rawBoundary = text.length;
  for (let index = states.length - 1; index >= 0; index -= 1) {
    limits[index] = boundary;
    rawLimits[index] = rawBoundary;
    if (!states[index].htmlAttributes || states[index].htmlBlockStart) rawBoundary = records[index]?.start ?? rawBoundary;
    if (states[index].code || states[index].fenced || states[index].metadata || states[index].html) boundary = records[index]?.start ?? boundary;
  }
  const topLevel = new Set(blocks.filter(({ kind }) => kind === 'html').map(({ start }) => start));
  let line = 0;
  for (let start = 0; start < text.length; start += 1) {
    if (diagnostics) diagnostics.htmlScannerSteps = (diagnostics.htmlScannerSteps ?? 0) + 1;
    if (text[start] === '\n') { line += 1; continue; }
    if (text[start] !== '<') continue;
    if (!states[line]?.htmlAttributes && markdownEscaped(text, start)) continue;
    const limit = states[line]?.htmlAttributes ? rawLimits[line] : Math.min(limits[line], (records[line]?.inlineBoundary ?? text.length) + 1);
    // Inline comments have already been masked only when closed within their
    // paragraph. Consume-to-boundary is reserved for raw HTML block comments.
    if (states[line]?.htmlAttributes && text.startsWith('<!--', start)) {
      const end = Math.min(comments.get(start) ?? text.length, limit);
      for (; start < end; start += 1) if (text[start] === '\n') line += 1;
      start -= 1;
      continue;
    }
    const end = tags.get(start);
    if (!end || end > limit) continue;
    let tagLine = line, skipUntil = 0;
    for (let cursor = start; cursor < end; cursor += 1) {
      if (diagnostics) diagnostics.htmlScannerSteps = (diagnostics.htmlScannerSteps ?? 0) + 1;
      if (cursor < skipUntil) continue;
      output[cursor] = text[cursor];
      if (text[cursor] === '\n') {
        tagLine += 1;
        skipUntil = cursor + 1 + (states[tagLine]?.containerPrefix ?? records[tagLine]?.context.quoted.contentIndex ?? 0);
      }
    }
    const executable = /^<(pre|textarea|xmp|listing)(?=[\s/>])/i.exec(text.slice(start, end));
    if (executable && !topLevel.delete(line + 1)) blocks.push({ start: line + 1, kind: 'html', lines: [{ line: line + 1, value: executable[0] }] });
    start = end - 1;
    line = tagLine;
  }
  return output.join('');
}

export function parseMarkdown(text, diagnostics) {
  if (Buffer.byteLength(text) > MAX_SEMANTIC_INPUT_BYTES) throw new Error('Markdown exceeds 2 MiB');
  const lines = text.split('\n');
  // Bound container prefixes before shared reference/continuation analysis.
  for (const raw of lines) {
    let nested = raw, depth = 0, prefix;
    while ((prefix = /^(?: {0,3}>[ \t]?| {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+)/.exec(nested))) { nested = nested.slice(prefix[0].length); if (++depth > 64) throw new Error("Markdown container nesting exceeds 64 levels"); }
  }
  const records = markdownLineRecords(text), states = [], stack = [];
  const metadataEnd = frontMatterEnd(lines);
  const blocks = [], headings = [];
  let indented = null, headingParagraph = [];
  const appendCode = (line, value) => { if (!indented) { indented = { start: line, kind: "indented", lines: [] }; blocks.push(indented); } indented.lines.push({ line, value }); };
  let previousBlank = true, previousCode = false, paragraphOpen = false, fence = null, htmlEnd = null, openedAt = 0;
  for (const [lineIndex, source] of lines.entries()) {
    const raw = records[lineIndex]?.line ?? source.replace(/\r$/, '');

    if (lineIndex <= metadataEnd) {
      states.push({ code: false, fenced: false, metadata: true, listContent: 0 });
      continue;
    }
    if (fence) {
      const fenceView = referenceLineView(raw.replace(/\r$/, ''), fence.base);
      const contained = fence.quoteDepth ? fenceView.quoteDepth >= fence.quoteDepth && stripColumns(fenceView.content, fence.base) != null : raw.trim() === '' || stripColumns(fenceView.content, fence.base) != null;
      if (contained) {
        states.push({ code: false, fenced: true, listContent: fence.base });
        if (closesFence(raw, fence)) fence = null;
        else {
          const content = stripColumns(fenceView.content, fence.base) ?? fenceView.content;
          fence.block.lines.push({ line: lineIndex + 1, value: content.slice(Math.min(fence.indent, /^ */.exec(content)[0].length)) });
        }
        paragraphOpen = false;
      headingParagraph = [];
        previousBlank = previousCode = false;
        continue;
      }
      fence = null;
    }
    if (htmlEnd) {
      const htmlView = referenceLineView(raw.replace(/\r$/, ''), htmlEnd.base, htmlEnd.quoteDepth), body = htmlView.content, contained = htmlView.quoteDepth >= htmlEnd.quoteDepth && (!body.trim() || htmlEnd.base === 0 || indentationColumns(body) >= htmlEnd.base);
      if (!contained || htmlEnd.blank && !body.trim()) htmlEnd = null;
      else { if (htmlEnd.block) htmlEnd.block.lines.push({ line: lineIndex + 1, value: body }); states.push({ code: false, fenced: false, html: !htmlEnd.comment, htmlAttributes: htmlEnd.attributes, containerPrefix: htmlView.contentIndex, listContent: htmlEnd.base }); if (htmlEnd.end.test(body)) htmlEnd = null; paragraphOpen = false; headingParagraph = []; previousBlank = !body.trim(); previousCode = false; continue; }
    }
    let base = stack.at(-1)?.content ?? 0;
    let view = records[lineIndex]?.priorActive === base ? records[lineIndex].context.quoted : referenceLineView(raw, base), line = view.content;
    if (line.trim() === '') {
      states.push({ code: false, fenced: false, listContent: base });
      paragraphOpen = false;
      headingParagraph = [];
      indented = null;
      previousBlank = true; previousCode = false;
      continue;
    }
    let indent = indentationColumns(line);
    // Indented code is classified before block HTML so sample openers cannot
    // hide rendered links that follow the sample.
    if (indent >= base + 4 && (previousBlank || previousCode || !paragraphOpen)) {
      appendCode(lineIndex + 1, stripColumns(line, base + 4));
      states.push({ code: true, fenced: false, listContent: base });
      paragraphOpen = false;
      headingParagraph = [];
      previousBlank = false; previousCode = true;
      continue;
    }
    indented = null;
    const activeLine = stripColumns(line, base);
    const thematicAtContainer = activeLine != null && isThematicBreak(activeLine);
    let item = thematicAtContainer ? null : records[lineIndex]?.priorActive === base ? records[lineIndex].context.marker : listItemIndent(line);
    if (item) {
      const marker = /^([ \t]*(?:[-+*]|\d{1,9}[.)]))([ \t]+)/.exec(line);
      if (marker && indentationColumns(marker[2]) > 4) item = { ...item, content: indentationColumns(marker[1]) + marker[1].trimStart().length + 1, index: marker[1].length + 1 };
    }
    if (item) { while (stack.length && item.marker <= stack.at(-1).marker) stack.pop(); stack.push(item); base = item.content; }
    if (stack.length > 64) throw new Error("Markdown container nesting exceeds 64 levels");
    let surfaceLine = item ? line.slice(item.index) : stripColumns(line, base) ?? line, blockEnd = htmlBlockEnd(surfaceLine, paragraphOpen);
    if (blockEnd && !item && indent < base) { while (stack.length && indent < stack.at(-1).content) stack.pop(); base = stack.at(-1)?.content ?? 0; view = referenceLineView(raw.replace(/\r$/, ''), base); line = view.content; surfaceLine = stripColumns(line, base) ?? line; blockEnd = htmlBlockEnd(surfaceLine, paragraphOpen); }
    if (blockEnd) {
      if (blockEnd.code) { blockEnd.block = { start: lineIndex + 1, kind: "html", lines: [{ line: lineIndex + 1, value: surfaceLine }] }; blocks.push(blockEnd.block); }
      states.push({ code: false, fenced: false, html: !blockEnd.comment, htmlBlockStart: true, htmlAttributes: blockEnd.attributes, containerPrefix: view.contentIndex + (item?.index ?? 0), listContent: base });
      if (!blockEnd.end.test(surfaceLine.slice(surfaceLine.indexOf('<') + 1))) htmlEnd = { ...blockEnd, base, quoteDepth: view.quoteDepth };
      paragraphOpen = false;
      headingParagraph = [];
      previousBlank = previousCode = false;
      continue;
    }
    if (!item && (previousBlank || fenceMarker(referenceLineView(raw.replace(/\r$/, ''), 0).content))) {
      while (stack.length && indent < stack.at(-1).content) stack.pop();
      base = stack.at(-1)?.content ?? 0;
      view = referenceLineView(raw.replace(/\r$/, ''), base);
      line = view.content;
      indent = indentationColumns(line);
    }
    base = stack.at(-1)?.content ?? 0;
    surfaceLine = item ? line.slice(item.index) : stripColumns(line, base) ?? line;
    const opening = fenceMarker(surfaceLine, 0);
    const open = opening && { ...opening, base };
    const code = !open && (item ? indentationColumns(surfaceLine) >= 4 : indent >= base + 4 && (previousBlank || previousCode || !paragraphOpen));
    states.push({ code, fenced: Boolean(open), listContent: base });
    if (open) {
      const block = { start: lineIndex + 1, kind: "fenced", marker: open.marker, info: open.info, lines: [] };
      blocks.push(block);
      fence = { ...open, quoteDepth: view.quoteDepth, block };
      openedAt = states.length;
    }
    if (code) appendCode(lineIndex + 1, item ? stripColumns(surfaceLine, 4) : stripColumns(line, base + 4));
    const heading = !open && !code && !view.quoteDepth && !base && /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    const structuralHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(surfaceLine);
    const underline = paragraphOpen && !open && !code && /^ {0,3}(?:=+|-+)[ \t]*$/.test(surfaceLine);
    const thematic = isThematicBreak(surfaceLine);
    if (heading) headings.push({ index: lineIndex, text: heading[1] });
    else if (underline && headingParagraph.length && !base && !view.quoteDepth) headings.push({ index: headingParagraph[0].index, text: headingParagraph.map(({ text }) => text).join(" ") });
    if (structuralHeading || underline || thematic || open || code || base || view.quoteDepth) headingParagraph = [];
    else headingParagraph.push({ index: lineIndex, text: line.replace(/^[ \t]*/, "").replace(/[ \t]*$/, "") });
    paragraphOpen = !open && !code && !structuralHeading && !underline && !thematic;
    previousBlank = false;
    previousCode = code;
  }
  const masked = lines.map((line, index) => states[index].html && states[index].containerPrefix ? line.slice(0, states[index].containerPrefix) + '\0'.repeat(line.length - states[index].containerPrefix) : states[index].code || states[index].fenced || states[index].html || states[index].metadata ? ' '.repeat(line.length) : line).join('\n');
  // Complete inline tags precede code-span masking; raw blocks do not parse
  // Markdown escapes or backticks. Both paths keep original source offsets.
  const inline = maskInline(masked, diagnostics, records).visible.split('\n');
  const rendered = lines.map((line, index) => states[index].htmlAttributes ? line : inline[index]).join('\n');
  const html = renderedHtmlTags(rendered, states, blocks, records, diagnostics);
  blocks.sort((a, b) => a.start - b.start);
  return { headings, blocks, lines, records, states, unclosedFence: fence ? openedAt : 0, masked, html };
}
