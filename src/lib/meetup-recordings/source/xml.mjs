/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/xml.mjs @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
/**
 * xml.mjs — a tag-stack check that a document is well-formed XML.
 *
 * Counting start and end tags is not enough: a feed can balance <entry> and
 * still leave <media:group> unclosed, and the entry regex will then return
 * the earlier valid entry as if the document had parsed. This walk rejects
 * that before any entry text is handed to the matcher.
 *
 * It is a well-formedness check, not a namespace or DTD validator. With no
 * DTD, only the five predefined entities and numeric character references are
 * accepted. A hex reference must use a lowercase x (`&#x41;`, not `&#X41;`).
 * The code point has to be a legal Char; leading zeros do not make it a
 * different character and are not capped by spelling length. Comments, CDATA,
 * the XML declaration, processing instructions, and self-closing tags are
 * skipped as markup so a ">" inside a quoted attribute cannot end a tag.
 * Processing-instruction data is still scanned for illegal characters.
 */
export class XmlWellFormedError extends Error {
  /**
   * @param {string} reason short token: mismatch, unclosed, entity, attribute, ...
   */
  constructor(reason) {
    super(reason);
    this.name = "XmlWellFormedError";
    this.reason = reason;
  }
}

/**
 * Validate `xml`. When `entries` is an array, push each direct-child `entry`
 * element's outer markup, in order, after the whole document has been accepted.
 * A throw leaves the caller with nothing to commit.
 *
 * @param {string} xml
 * @param {string[] | null} [entries]
 */
function scan(xml, entries = null) {
  if (typeof xml !== "string") fail("type");
  const s = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const n = s.length;
  let i = 0;
  const stack = [];
  /** Start offsets of `entry` elements that are direct children of the root. */
  const entryAt = [];
  let seenRoot = false;

  const failAt = (reason) => {
    throw new XmlWellFormedError(reason);
  };

  const codeAt = (pos) => (pos >= n ? -1 : s.codePointAt(pos));
  const isWs = (cp) => cp === 0x20 || cp === 0x9 || cp === 0xa || cp === 0xd;

  function skipWs() {
    while (i < n && isWs(codeAt(i))) i += codeAt(i) > 0xffff ? 2 : 1;
  }

  function readName() {
    const cp0 = codeAt(i);
    if (!isNameStart(cp0)) failAt("name");
    const start = i;
    i += cp0 > 0xffff ? 2 : 1;
    while (i < n && isNameChar(codeAt(i))) {
      const cp = codeAt(i);
      i += cp > 0xffff ? 2 : 1;
    }
    return s.slice(start, i);
  }

  function readReference() {
    if (s[i] !== "&") failAt("entity");
    const semi = s.indexOf(";", i + 1);
    if (semi < 0) failAt("entity");
    const body = s.slice(i + 1, semi);
    if (body === "amp" || body === "lt" || body === "gt" || body === "apos" || body === "quot") {
      i = semi + 1;
      return;
    }
    if (codePointOfCharRef(body) == null) failAt("entity");
    i = semi + 1;
  }

  function readQuoted(reason) {
    const q = s[i];
    if (q !== '"' && q !== "'") failAt(reason);
    i += 1;
    while (i < n) {
      const c = s[i];
      if (c === q) {
        i += 1;
        return;
      }
      if (c === "<") failAt(reason);
      if (c === "&") {
        readReference();
        continue;
      }
      const cp = codeAt(i);
      if (!isXmlChar(cp)) failAt("char");
      i += cp > 0xffff ? 2 : 1;
    }
    failAt(reason);
  }

  function readEqQuoted(reason) {
    skipWs();
    if (s[i] !== "=") failAt(reason);
    i += 1;
    skipWs();
    const start = i + 1;
    readQuoted(reason);
    return s.slice(start, i - 1);
  }

  function readXmlDecl() {
    i += 5; // <?xml
    if (!isWs(codeAt(i))) failAt("declaration");
    skipWs();
    if (!s.startsWith("version", i) || isNameChar(codeAt(i + 7))) failAt("declaration");
    i += 7;
    const version = readEqQuoted("declaration");
    if (!/^1\.[0-9]+$/.test(version)) failAt("declaration");
    let sawEncoding = false;
    let sawStandalone = false;
    for (;;) {
      if (s.startsWith("?>", i)) {
        i += 2;
        return;
      }
      if (!isWs(codeAt(i))) failAt("declaration");
      skipWs();
      if (s.startsWith("?>", i)) {
        i += 2;
        return;
      }
      if (s.startsWith("encoding", i) && !isNameChar(codeAt(i + 8))) {
        if (sawEncoding || sawStandalone) failAt("declaration");
        i += 8;
        const encoding = readEqQuoted("declaration");
        if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(encoding)) failAt("declaration");
        sawEncoding = true;
        continue;
      }
      if (s.startsWith("standalone", i) && !isNameChar(codeAt(i + 10))) {
        if (sawStandalone) failAt("declaration");
        i += 10;
        const standalone = readEqQuoted("declaration");
        if (standalone !== "yes" && standalone !== "no") failAt("declaration");
        sawStandalone = true;
        continue;
      }
      failAt("declaration");
    }
  }

  function readComment() {
    i += 4; // <!--
    while (i < n) {
      if (s.startsWith("-->", i)) {
        i += 3;
        return;
      }
      // "--" is illegal inside a comment; "-->" was already handled.
      if (s.startsWith("--", i)) failAt("comment");
      const cp = codeAt(i);
      if (!isXmlChar(cp)) failAt("char");
      i += cp > 0xffff ? 2 : 1;
    }
    failAt("comment");
  }

  function readCData() {
    i += 9; // <![CDATA[
    const end = s.indexOf("]]>", i);
    if (end < 0) failAt("cdata");
    for (let j = i; j < end; ) {
      const cp = s.codePointAt(j);
      if (!isXmlChar(cp)) failAt("char");
      j += cp > 0xffff ? 2 : 1;
    }
    i = end + 3;
  }

  function readPi() {
    i += 2; // <?
    const target = readName();
    if (target.toLowerCase() === "xml") failAt("declaration");
    if (i < n && !isWs(codeAt(i)) && !s.startsWith("?>", i)) failAt("pi");
    const end = s.indexOf("?>", i);
    if (end < 0) failAt("pi");
    for (let j = i; j < end; ) {
      const cp = s.codePointAt(j);
      if (!isXmlChar(cp)) failAt("char");
      j += cp > 0xffff ? 2 : 1;
    }
    i = end + 2;
  }

  function readCharData() {
    while (i < n && s[i] !== "<") {
      if (s[i] === "&") {
        readReference();
        continue;
      }
      if (s.startsWith("]]>", i)) failAt("text");
      const cp = codeAt(i);
      if (!isXmlChar(cp)) failAt("char");
      i += cp > 0xffff ? 2 : 1;
    }
  }

  function noteEntry(start, selfClosing) {
    if (!entries) return;
    // Called only for an `entry` element. Direct child of the root: the stack
    // is [root] for a self-closing entry, or [root, entry] just after push.
    if (selfClosing) {
      if (stack.length === 1) entries.push(s.slice(start, i));
      return;
    }
    if (stack.length === 2) entryAt.push(start);
  }

  function readStartTag() {
    const start = i;
    i += 1; // <
    const name = readName();
    const attrs = new Set();
    for (;;) {
      if (i >= n) failAt("unclosed");
      const beforeWs = i;
      skipWs();
      if (s.startsWith("/>", i)) {
        i += 2;
        if (stack.length === 0) {
          if (seenRoot) failAt("root");
          seenRoot = true;
        }
        if (localName(name) === "entry") noteEntry(start, true);
        return;
      }
      if (s[i] === ">") {
        i += 1;
        if (stack.length === 0) {
          if (seenRoot) failAt("root");
          seenRoot = true;
        }
        stack.push(name);
        if (localName(name) === "entry") noteEntry(start, false);
        return;
      }
      // An attribute needs whitespace before its name. `/>` and `>` were checked after skip.
      if (i === beforeWs) failAt("attribute");
      const attr = readName();
      if (attrs.has(attr)) failAt("attribute");
      attrs.add(attr);
      skipWs();
      if (s[i] !== "=") failAt("attribute");
      i += 1;
      skipWs();
      readQuoted("attribute");
    }
  }

  function readEndTag() {
    i += 2; // </
    const name = readName();
    skipWs();
    if (s[i] !== ">") failAt("mismatch");
    i += 1;
    if (stack.length === 0 || stack[stack.length - 1] !== name) failAt("mismatch");
    stack.pop();
    if (entries && localName(name) === "entry" && stack.length === 1) {
      const from = entryAt.pop();
      if (from == null) failAt("mismatch");
      entries.push(s.slice(from, i));
    }
  }

  if (s.startsWith("<?xml", i) && isWs(codeAt(i + 5))) readXmlDecl();

  while (i < n) {
    if (stack.length > 0 && s[i] !== "<") {
      readCharData();
      continue;
    }
    if (isWs(codeAt(i))) {
      i += codeAt(i) > 0xffff ? 2 : 1;
      continue;
    }
    if (s[i] !== "<") failAt("root");
    if (s.startsWith("<!--", i)) {
      readComment();
      continue;
    }
    if (s.startsWith("<![CDATA[", i)) {
      if (stack.length === 0) failAt("cdata");
      readCData();
      continue;
    }
    if (s.startsWith("<?", i)) {
      readPi();
      continue;
    }
    if (s.startsWith("<!", i)) failAt("declaration");
    if (s.startsWith("</", i)) {
      readEndTag();
      continue;
    }
    readStartTag();
  }

  if (stack.length !== 0) failAt("unclosed");
  if (!seenRoot) failAt("root");
}

function localName(name) {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

/**
 * Code point of a numeric character reference body (`#86` or `#x56`), or null
 * when it is not a legal XML Char. Hex form requires a lowercase x. Leading
 * zeros do not change the value; a long spelling of a legal Char is legal.
 * @param {string} body
 * @returns {number | null}
 */
export function codePointOfCharRef(body) {
  let digits;
  let radix;
  if (typeof body !== "string" || body[0] !== "#") return null;
  if (/^[0-9]+$/.test(body.slice(1))) {
    digits = body.slice(1);
    radix = 10;
  } else if (/^x[0-9A-Fa-f]+$/.test(body.slice(1))) {
    digits = body.slice(2);
    radix = 16;
  } else {
    return null;
  }
  const significant = digits.replace(/^0+/, "") || "0";
  // 0x10FFFF is 7 decimal digits and 6 hex digits. Anything longer cannot be a
  // Char, and Number() would round it instead of rejecting it.
  if (significant.length > (radix === 16 ? 6 : 7)) return null;
  const cp = radix === 16 ? parseInt(significant, 16) : Number(significant);
  return isXmlChar(cp) ? cp : null;
}

function isXmlChar(cp) {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function isNameStart(cp) {
  return (
    cp === 0x3a ||
    cp === 0x5f ||
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0xc0 && cp <= 0xd6) ||
    (cp >= 0xd8 && cp <= 0xf6) ||
    (cp >= 0xf8 && cp <= 0x2ff) ||
    (cp >= 0x370 && cp <= 0x37d) ||
    (cp >= 0x37f && cp <= 0x1fff) ||
    (cp >= 0x200c && cp <= 0x200d) ||
    (cp >= 0x2070 && cp <= 0x218f) ||
    (cp >= 0x2c00 && cp <= 0x2fef) ||
    (cp >= 0x3001 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfdcf) ||
    (cp >= 0xfdf0 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0xeffff)
  );
}

function isNameChar(cp) {
  return (
    isNameStart(cp) ||
    cp === 0x2d ||
    cp === 0x2e ||
    (cp >= 0x30 && cp <= 0x39) ||
    cp === 0xb7 ||
    (cp >= 0x300 && cp <= 0x36f) ||
    (cp >= 0x203f && cp <= 0x2040)
  );
}

/** @param {string} xml */
export function assertXmlWellFormed(xml) {
  scan(xml, null);
}

/**
 * Well-formedness plus the outer markup of each `entry` that is a direct
 * child of the root. Throws XmlWellFormedError instead of returning a prefix.
 *
 * @param {string} xml
 * @returns {string[]}
 */
export function xmlEntryElements(xml) {
  const entries = [];
  scan(xml, entries);
  return entries;
}
