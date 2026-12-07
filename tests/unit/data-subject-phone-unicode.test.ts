/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
import * as livePhone from '@/lib/data-subject-rights/phone-lookup';
import * as liveAlias from '@/lib/data-subject-rights/alias';
import { planErasure } from '@/lib/data-subject-rights/erasure-plan';
import { subjectCoverageContext } from '@/lib/data-subject-rights/coverage';
import { KNOWN_LIMITS } from '@/lib/data-subject-rights/inventory';
import { COVERAGE_MODELS } from '@/lib/data-subject-rights/coverage-models';
import { redactString, valueMentionsSubject } from '@/lib/data-subject-rights/redact';
import { redactString as mainRedact, valueMentionsSubject as mainMentions, emailValueMatches as mainEmailMatches, rewriteReceiptEmails as mainReceipt } from '../fixtures/data-subject-rights/main-redact';
import { corpusSize } from '../lanes.mjs';

const bag = (phones = ['5551234567']) => ({
  subjectEmail: 'phone-test@example.com', emails: [], phones: new Set(phones), clerk: new Set<string>(),
});
const wide = (text: string) => text.replace(/[0-9]/g, digit => String.fromCharCode(digit.charCodeAt(0) + 0xfee0));
const words = [
  ['Latin', 'Café'], ['decomposed Latin', 'Cafe\u0301'], ['Greek', 'τηλέφωνο'],
  ['Cyrillic', 'телефон'], ['Armenian', 'հեռախոս'], ['Hebrew RTL', 'טלפון'],
  ['Arabic RTL', 'هاتف'], ['Devanagari mark', 'की'], ['Bengali', 'ফোন'],
  ['Tamil', 'தொலைபேசி'], ['Thai mark', 'ราคานี้'], ['Han', '電話'],
  ['Hangul', '전화'], ['Hiragana', 'でんわ'], ['astral letter', '𐐀'],
  ['Arabic digit', '١'], ['astral digit', '𝟙'], ['emoji', '😀'],
  ['emoji ZWJ sequence', '👩‍💻'], ['joiner', '\u200d'], ['nonjoiner', '\u200c'],
  ['zero width space', '\u200b'], ['RTL mark', '\u200f'], ['variation selector', '\ufe0f'],
  ['enclosing mark', '\u20dd'], ['ASCII control', 'Google'],
] as const;

it.each(words)('redacts after a prose plus in %s and preserves its separated mirror', (_label, word) => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const space of [' ', '\t', '\u00a0', '\u2003']) {
      for (const digits of ['555 123 4567', '５５５ １２３ ４５６７']) {
        const subject = bag();
        const text = `${word}${plus}${space}12 ${digits}`;
        expect(redactString(text, subject)).toBe(`${word}${plus}${space}12 [redacted]`);
        expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
        expect(valueMentionsSubject({ [text]: null }, [], subject.phones)).toBe(true);
        // A spaced plus cannot suppress an independently readable subject.
        const neighbour = `${word}: ${plus}${space}44 ${digits}`;
        const expected = neighbour.replace(digits, '[redacted]');
        expect(redactString(neighbour, subject)).toBe(expected);
        expect(valueMentionsSubject(neighbour, [], subject.phones)).toBe(true);
      }
    }
  }
});

it.each([
  ['NANP', ['5551234567'], '+ 1 555 123 4567', '+ [redacted]'],
  ['NANP tab', ['5551234567'], '+\t1\t555\t123\t4567', '+\t[redacted]'],
  ['NANP NBSP', ['5551234567'], '+\u00a01\u00a0555\u00a0123\u00a04567', '+\u00a0[redacted]'],
  ['encoded', ['5551234567'], '%2B 1 555 123 4567', '%2B [redacted]'],
  ['encoded tab', ['5551234567'], '%2b\t1 555 123 4567', '%2b\t[redacted]'],
  ['encoded NBSP', ['5551234567'], '%2B\u00a01 555 123 4567', '%2B\u00a0[redacted]'],
  ['area', ['5551234567'], '(555) 123-4567', '[redacted]'],
  ['NANP area', ['5551234567'], '+ 1 (555) 123-4567', '+ [redacted]'],
  ['wrapped country', ['5551234567'], '+ (1) 555 123 4567', '+ [redacted]'],
  ['dots', ['5551234567'], '555.123.4567', '[redacted]'],
  ['NANP dots', ['5551234567'], '+ 1.555.123.4567', '+ [redacted]'],
  ['hyphens', ['5551234567'], '555-123-4567', '[redacted]'],
  ['NANP hyphens', ['5551234567'], '+ 1-555-123-4567', '+ [redacted]'],
  ['extension x', ['5551234567'], '555-123-4567x99', '[redacted]'],
  ['extension ext', ['5551234567'], '555-123-4567ext.23', '[redacted]'],
  ['UK', ['442079460958'], '+ 44 20 7946 0958', '+ [redacted]'],
  ['UK tab', ['442079460958'], '+\t44\t20\t7946\t0958', '+\t[redacted]'],
  ['UK NBSP', ['442079460958'], '+\u00a044\u00a020\u00a07946\u00a00958', '+\u00a0[redacted]'],
  ['UK encoded', ['442079460958'], '%2B 44 20 7946 0958', '%2B [redacted]'],
  ['UK trunk', ['442079460958'], '+ 44 (0) 20 7946 0958', '+ [redacted]'],
  ['Japan spaced', ['819012345678'], '電話+ 81 90 1234 5678', '電話+ [redacted]'],
  ['Japan compact', ['819012345678'], '電話+819012345678', '電話[redacted]'],
  ['overlap', ['4156283471', '6283471962'], '415 628 3471 962', '[redacted]'],
  ['overlap area', ['4156283471', '6283471962'], '(415) 628 3471 962', '[redacted]'],
  ['separate', ['4156283471', '6283471962'], '4156283471 6283471962', '[redacted] [redacted]'],
  ['overlap neighbour', ['4156283471', '6283471962'], '415 628 3471 962; neighbour: 415-628-3472', '[redacted]; neighbour: 415-628-3472'],
  ['wide digits', ['5551234567'], '５５５１２３４５６７', '[redacted]'],
  ['wide prose', ['5551234567'], '電話５５５１２３４５６７です', '電話[redacted]です'],
  ['wide NANP', ['5551234567'], '＋１ ５５５ １２３ ４５６７', '[redacted]'],
  ['wide spaced NANP', ['5551234567'], '＋ １ ５５５ １２３ ４５６７', '＋ [redacted]'],
  ['no plus', ['5551234567'], '44 555 123 4567', '44 [redacted]'],
  ['space tail', ['5551234567'], '555 123 4567 999', '[redacted] 999'],
  ['space head', ['5551234567'], '100 555 123 4567', '100 [redacted]'],
  ['product limit', ['5551234567'], 'ORDER-5551234567', 'ORDER-[redacted]'],
  ['newline prefix', ['5551234567'], '+\n44 555 123 4567', '+\n44 [redacted]'],
  ['date collision', ['20261201'], '2026-12-01', '[redacted]'],
  ['IP collision', ['19216811'], '192.168.1.1', '[redacted]'],
  ['parenthesized prefix limit', ['5551234567'], '+ (44) 555 123 4567', '+ (44) [redacted]'],
  ['spaced extension limit', ['5551234567'], '555-123-4567 x5551234567', '[redacted] x5551234567'],
] as const)('pins review output: %s', (_label, phones, input, output) => {
  const subject = bag([...phones]);
  expect(redactString(input, subject)).toBe(output);
  expect(valueMentionsSubject(input, [], subject.phones)).toBe(true);
});

it('preserves every review neighbour and documented newline or whole-token boundary', () => {
  const subject = bag();
  for (const text of [
    '+ 44 555 123 4567', '+\t44 555 123 4567', '+\u00a044 555 123 4567',
    '%2B 44 555 123 4567', '%2b\t44 555 123 4567', '+445551234567',
    '555-123-4568', '555 123 4568', '555-123-4567-999', '5551234567999',
    'ORDER5551234567', '#5551234567', '94105-1234', 'SW1A 1AA', '2026-12-01', '192.168.1.1',
    '555-123-\n4567', '555 123\n4567', '555-123-\r\n4567', 'call x5551234567 now',
  ]) {
    const expected = mainRedact(text, subject);
    checkPhoneSurfaces(text, expected);
  }
  for (const text of ['4156283471962', '415-628-3471-962']) {
    const overlapping = bag(['4156283471', '6283471962']);
    expect(redactString(text, overlapping)).toBe(text);
    expect(valueMentionsSubject(text, [], overlapping.phones)).toBe(false);
  }
  for (const prefix of ['+', '%2B', '＋']) {
    for (const country of ['44', '49', '81', '91']) {
      const text = `${prefix} ${wide(country)} ５５５ １２３ ４５６７`;
      checkPhoneSurfaces(text, text.replace('５５５ １２３ ４５６７', '[redacted]'));
    }
  }
});

it('covers all Unicode script letters, marks, numbers, emoji and format controls before plus', () => {
  const subject = bag();
  const failures: number[] = [];
  let checked = 0;
  // Enumerating every assigned character in these classes covers every script
  // supported by the runtime, including astral letters and inherited marks.
  const attached = /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Component}\p{Cf}]/u;
  for (let cp = 0; cp <= 0x10ffff; cp += 1) {
    const char = String.fromCodePoint(cp);
    if (!attached.test(char)) continue;
    checked += 1;
    const plus = cp % 2 ? '+' : '%2B';
    const text = `${char}${plus} 12 555 123 4567`;
    if (redactString(text, subject) !== `${char}${plus} 12 [redacted]` ||
        !valueMentionsSubject(text, [], subject.phones)) failures.push(cp);
  }
  expect(checked).toBeGreaterThan(140000);
  expect(failures).toEqual([]);
}, 30000);

// Preserve the original static registration while running all three partitions.
it('never loses main recall across a seeded generated corpus of subject-containing free text', () => {
  checkSeededRecallPartition(0);
}, 60000);

it.each([1, 2])('never loses main recall across a seeded generated corpus of subject-containing free text (partition %i)', (partition) => {
  checkSeededRecallPartition(partition);
}, 60000);

// The PR lane replays the same RNG stream but compares only the first
// SEEDED_WINDOW indices of each partition; the nightly lane compares all
// 4,000. Each shape below combines index-driven selectors, and the longest
// joint period is the Unicode-boundary shape's: lcm(64 prefix, 192 join,
// 12 supported code, 84 boundary, 3 form) = 1,344. A window at least that
// long exercises every selector combination of every shape. Recompute
// SHAPE_CYCLE when a selector or its divisor changes.
const SEEDED_PARTITION = 4000;
const SHAPE_CYCLE = 1344;
const SEEDED_WINDOW = corpusSize(SEEDED_PARTITION, SHAPE_CYCLE);

function checkSeededRecallPartition(partition: number) {
  let state = 491579;
  const next = (size: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % size;
  };
  const failures: number[] = [];
  let compared = 0;
  let mixedWidthCompared = 0;
  for (let index = 0; index < 12000; index += 1) {
    const digits = `${2 + next(8)}${Array.from({ length: 9 }, () => next(10)).join('')}`;
    const subject = bag([digits]);
    const separators = [' ', '\t', '\u00a0', '\u2003', '-', '.'];
    const separator = separators[next(separators.length)]!;
    const forms = [digits, `${digits.slice(0, 3)}${separator}${digits.slice(3, 6)}${separator}${digits.slice(6)}`,
      `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`, `+1 ${digits}`, `00 ${digits}`];
    const word = [...words.map(([, word]) => word), '.', ')', '€', '•', 'tel:', ':', '\ue000', '\u0000', '\u0001'][next(words.length + 9)]!;
    // Free prose attached to a plus is deliberately distinct from a real
    // foreign country code. Those intentional main corrections have mirrors above.
    const contexts = ['+ 12 ', 'x + 12 ', '+ 2 ', 'Seats 3 + 2 ', '', `${word}+ 12 `, `${word}%2B\t12 `, `${word}: `, 'Call ', 'ticket 0042 '];
    const tails = [' today', '; neighbour: 555-987-6543', '\nnext line', 'です', ' (24 hours)'];
    const text = `${contexts[next(contexts.length)]}${forms[next(forms.length)]}${tails[next(tails.length)]}`;
    // Replay the same RNG stream in each partition; together they cover all
    // 12,000 original indices and every mandatory shape without a timeout bump.
    if (Math.floor(index / SEEDED_PARTITION) !== partition || index % SEEDED_PARTITION >= SEEDED_WINDOW) continue;
    const baseline = mainRedact(text, subject);
    // Never skip a main-positive just because discovery disagrees with erasure.
    if (baseline !== text || mainMentions(text, [], subject.phones)) {
      compared += 1;
      if (!valueMentionsSubject(text, [], subject.phones) || redactString(text, subject) !== baseline) failures.push(index);
    }
    // Cycle through every regression shape independently of the seeded choices.
    const plus = ['+', '%2B', '%2b', '＋'][index % 4]!;
    const gap = ['', ' ', '\t', '\u00a0'][Math.floor(index / 4) % 4]!;
    const prefix = ['', '\n', '.', '電話'][Math.floor(index / 16) % 4]!;
    const join = ['', '-', ' '][Math.floor(index / 64) % 3]!;
    const continuation = ['－', '．'][Math.floor(index / 192) % 2]!;
    const dash = ['‐', '–', '−'][index % 3]!;
    const supportedWidePrefix = ['１', '７', '２０', '４４'][Math.floor(index / 3) % 4]!;
    const mixedWidthShapes = [
      `${prefix}${plus}${gap}${supportedWidePrefix}${digits}`,
      `${prefix}${plus}${gap}${supportedWidePrefix}0 ${forms[index % 3]}`,
      `${prefix}${plus}${gap}${supportedWidePrefix}00\t${digits}`,
      `${prefix}${plus}${gap}${supportedWidePrefix}0９${digits}`,
    ].map(text => ({ text, phone: digits }));
    const supportedCode = ['1', '7', '44', '358'][Math.floor(index / 3) % 4]!;
    const unicodeBoundary = ['‐', '–', '−', '－', '．', '（', '）'][Math.floor(index / 12) % 7]!;
    const separatedCode = ['４4', '４４', '３5８', '７'][Math.floor(index / 7) % 4]!;
    const shapes = [
      { text: `+44 ５５５ ${digits.slice(3, 6)} ${digits.slice(6)}`, phone: digits.slice(3) },
      ...mixedWidthShapes,
      { text: `${prefix}${plus}${gap}${supportedCode}${join === ' ' ? ' ' : ''}${unicodeBoundary}${forms[index % 3]}`, phone: digits },
      { text: `${prefix}${plus}${gap}${separatedCode} ${digits}`, phone: digits },
      { text: `${prefix}${plus}${gap}${separatedCode} 0 ${digits}`, phone: digits },
      { text: `${prefix}＋${gap}44 ${index % 2 ? '0 ' : ''}${digits}`, phone: digits },
      { text: `＋${digits}９`, phone: digits },
      ...['+ 12 ', 'x + 12 ', '+ 2 ', 'Seats 3 + 2 '].map(context => ({ text: `${context}${digits}`, phone: digits })),
      { text: `${['', 'Call', '.', '\n', 'Call\n', '#', '_'][index % 7]}＋${digits}`, phone: digits },
      { text: `９${join}${digits}`, phone: digits },
      { text: `${digits}${join}９`, phone: digits },
      { text: `${digits}${continuation}999`, phone: digits },
      { text: `${plus}1000${continuation}${digits}`, phone: digits },
      { text: `＋1000 ${digits}`, phone: digits },
      { text: `999${dash}${forms[index % 3]}`, phone: digits },
      { text: `${forms[index % 3]}${dash}999`, phone: digits },
      { text: `${plus}1000${dash}${digits}`, phone: digits },
      { text: `${forms[index % 3]} ${dash}999`, phone: digits },
      { text: `${prefix}${plus} ${['1000', '0044', '1234', '1200', '2024'][index % 5]} ${forms[index % 3]}`, phone: digits },
      { text: `${prefix}${plus}${gap}${['５', '９', '１２', '００４４'][index % 4]}${join}${digits}`, phone: digits },
      { text: `ＴＥＬ${forms[index % 3]}ｘ12`, phone: digits },
      { text: `${digits}${continuation}９９９`, phone: digits },
      { text: `${prefix}${plus}${gap}44 (0) ${digits}`, phone: `44${digits}` },
      { text: `${prefix}${plus}${gap}44 (0) ${digits}`, phone: `440${digits}` },
    ];
    for (const shape of shapes) {
      const shapedSubject = bag([shape.phone]);
      const mainPositive = mainRedact(shape.text, shapedSubject) !== shape.text ||
        mainMentions(shape.text, [], shapedSubject.phones);
      if (mainPositive) {
        compared += 1;
        if (mixedWidthShapes.includes(shape)) mixedWidthCompared += 1;
        const result = redactString(shape.text, shapedSubject);
        // Head may also consume a compact full-width plus that main leaves.
        // Every main-positive must actually erase and leave no main-readable span.
        if (result === shape.text || mainRedact(result, shapedSubject) !== result ||
            !valueMentionsSubject(shape.text, [], shapedSubject.phones)) failures.push(index);
        checkPhoneSurfaces(shape.text, result, [shape.phone]);
      }
    }
  }
  expect(SEEDED_WINDOW).toBeGreaterThanOrEqual(SHAPE_CYCLE);
  expect(compared).toBeGreaterThan((10000 * SEEDED_WINDOW) / SEEDED_PARTITION);
  expect(mixedWidthCompared).toBe(4 * SEEDED_WINDOW);
  expect(failures).toEqual([]);
}

it('preserves generated foreign neighbours across width, prefix and separator variants', () => {
  for (let index = 0; index < 2000; index += 1) {
    const digits = `555${String(index).padStart(7, '0')}`;
    const subject = bag([digits]);
    const code = ['44', '49', '81', '91'][index % 4];
    const plus = ['+', '%2B', '%2b', '＋'][Math.floor(index / 4) % 4];
    const space = [' ', '\t', '\u00a0', '\u2003'][Math.floor(index / 16) % 4];
    const local = `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
    const number = `${code}${space}${local}`;
    const text = `${words[index % words.length]![1]}: ${plus}${space}${index % 2 ? wide(number) : number}`;
    const baseline = mainRedact(text, subject);
    const result = redactString(text, subject);
    expect(result).not.toBe(text);
    expect(mainRedact(result, subject)).toBe(result);
    expect(mainMentions(result, [], subject.phones)).toBe(false);
    if (baseline !== text) expect(result).toBe(baseline);
    checkPhoneSurfaces(text, text.replace(index % 2 ? wide(local) : local, '[redacted]'), [digits]);
  }
});


function checkPhoneSurfaces(input: string, expected: string, phones = ['5551234567']) {
  const subject = bag(phones);
  const mentions = input !== expected;
  expect(redactString(input, subject)).toBe(expected);
  expect(valueMentionsSubject(input, [], subject.phones)).toBe(mentions);
  expect(valueMentionsSubject({ [input]: null }, [], subject.phones)).toBe(mentions);
  expect(valueMentionsSubject({ nested: [input] }, [], subject.phones)).toBe(mentions);
  const spec = COVERAGE_MODELS.find(item => item.model === 'KarmaLedgerEntry')!;
  const metadata = { [input]: { nested: [input], keep: 'unrelated' } };
  const delta = planErasure(spec, { id: 'row-1', clerkUserId: `erased.${'a'.repeat(64)}`, metadata }, { owned: true },
    subjectCoverageContext({ subjectEmail: subject.subjectEmail, phones, clerkIds: [] }));
  const expectedDelta = mentions ? { metadata: { [expected]: { nested: [expected], keep: 'unrelated' } } } : {};
  expect(delta).toStrictEqual(expectedDelta);
}

it('restores frozen-main recall after every non-whitespace prefix category on all phone surfaces', () => {
  for (const prefix of ['.', ')', '€', '•', 'tel:', ':', '\ue000', '\uf8ff', '\u{f0000}', '\u0000', '\u0001', '\u007f', '\u0085']) {
    for (const plus of ['+', '%2B', '%2b', '＋']) {
      for (const code of ['12', '44']) {
        const text = `${prefix}${plus} ${code} 555 123 4567`;
        const expected = `${prefix}${plus} ${code} [redacted]`;
        expect(mainRedact(text, bag())).toBe(expected);
        expect(mainMentions(text, [], bag().phones)).toBe(true);
        checkPhoneSurfaces(text, expected);
        const neighbour = `${prefix}${plus} ${code} 555 987 6543`;
        checkPhoneSurfaces(neighbour, neighbour);
      }
    }
  }
  for (const text of ['+ 44 555 123 4567', 'Café: + 44 555 123 4567', 'tel:+44 555 123 4567', '+ 49 555 987 6543']) {
    checkPhoneSurfaces(text, mainRedact(text, bag()));
  }
});

it('compares all BMP and deterministic astral prefix code points to frozen-main recall', () => {
  const subject = bag();
  let compared = 0;
  const failures: number[] = [];
  // All BMP scalar values, then a fixed stride across every supplementary plane.
  // No character-category allowlist: punctuation, private use and controls count.
  for (let cp = 0; cp <= 0x10ffff; cp += cp < 0x10000 ? 1 : 257) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const prefix = String.fromCodePoint(cp);
    if (/\s/u.test(prefix) && cp !== 0xfeff) continue;
    for (const plus of ['+', '%2B', '%2b', '＋']) {
      const text = `${prefix}${plus} 12 555 123 4567`;
      const baseline = mainRedact(text, subject);
      if (baseline === text) continue;
      compared += 1;
      if (redactString(text, subject) !== baseline || !valueMentionsSubject(text, [], subject.phones) ||
          !valueMentionsSubject({ [text]: null }, [], subject.phones)) failures.push(cp);
    }
  }
  expect(compared).toBeGreaterThan(190000);
  expect(failures.length).toBe(0);
}, 60000);

it('isolates line-final prose from country-code classification across line breaks and controls', () => {
  for (const line of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    for (const control of ['', '\u200d', '\u200f', '\u0000']) {
      for (const plus of ['+', '%2B', '%2b', '＋']) {
        // A control before the line break must not let earlier prose affect it.
        const prefix = `Note${control}${line}`;
        const foreign = `${prefix}${plus} 44 555 123 4567`;
        checkPhoneSurfaces(foreign, mainRedact(foreign, bag()));
        const local = `${prefix}${plus} 1 555 123 4567`;
        checkPhoneSurfaces(local, `${prefix}${plus} [redacted]`);
        for (const gap of ['', ' ']) {
          const text = `${prefix}${plus}${gap}44 (0) 20 7946 0958`;
          checkPhoneSurfaces(text, `${prefix}${gap ? plus + gap : ''}[redacted]`, ['442079460958']);
          const neighbour = `${prefix}${plus}${gap}44 (0) 20 7946 0959`;
          checkPhoneSurfaces(neighbour, neighbour, ['442079460958']);
          // A control immediately before plus is attached text, not whitespace.
          if (control) {
            const attached = `Note${line}${control}${plus}${gap}44 (0) 20 7946 0958`;
            checkPhoneSurfaces(attached, `Note${line}${control}${gap ? plus + gap : ''}[redacted]`, ['442079460958']);
          }
        }
      }
    }
  }
});

it('redacts international trunk forms attached to Unicode scripts and combining sequences', () => {
  for (const [, word] of words.filter(([, word]) => !/^[A-Za-z]+$/.test(word))) {
    for (const plus of ['+', '%2B', '%2b', '＋']) {
      for (const gap of ['', ' ', '\t', '\u00a0']) {
        const text = `${word}${plus}${gap}44 (0) 20 7946 0958`;
        const expected = `${word}${gap ? plus + gap : ''}[redacted]`;
        const subject = bag(['442079460958']);
        if (!gap && plus !== '＋') expect(mainRedact(text, subject)).toBe(expected);
        checkPhoneSurfaces(text, expected, ['442079460958']);
        const neighbour = `${word}${plus}${gap}44 (0) 20 7946 0959`;
        checkPhoneSurfaces(neighbour, neighbour, ['442079460958']);
      }
    }
  }
});

it('keeps multiline phone groups as an explicit JSON and discovery boundary', () => {
  for (const line of ['\n', '\r\n']) {
    for (const text of [`555-123-${line}4567`, `555 123${line}4567`, `555-123-${line}4568`]) {
      checkPhoneSurfaces(text, text);
    }
    checkPhoneSurfaces(`555-123-4567${line}555-987-6543`, `[redacted]${line}555-987-6543`);
  }
});


it('redacts full-width separators in free text and JSON without cutting a longer number', () => {
  for (const separator of ['－', '．', '-－', '.．']) {
    const text = `５５５${separator}１２３${separator}４５６７`;
    checkPhoneSurfaces(text, '[redacted]');
    checkPhoneSurfaces(`電話${text}です`, '電話[redacted]です');
    checkPhoneSurfaces(`＋１${separator}${text}`, '[redacted]');
    for (const neighbour of [
      `５５５${separator}１２３${separator}４５６８`, `${text}${separator}９９９`,
      `９９９${separator}${text}`, `＋４４${separator}${text}`,
    ]) checkPhoneSurfaces(neighbour, neighbour);
  }
});

it('pins the full phone prefix and multiline limitation shown to operators', () => {
  expect(KNOWN_LIMITS).toContain(
    'Free-text and JSON phone matching preserves compact ASCII + and %2B/%2b country-prefix boundaries unless preceded by ASCII token glue. Run-level foreign-number protection requires an ASCII + or %2B/%2b directly attached to an all-ASCII first digit group. Spaced pluses, full-width ＋ and mixed-width calling-code groups cannot suppress a following subject span. Unsupported codes and four-or-more-digit first groups cannot hide a subject span that the original ASCII matcher erases. Ambiguous short groups such as + 2 and + 12 cannot hide a following subject span. Spaced pluses do not gain protection from preceding whitespace, punctuation, symbols, private-use characters, letters, marks or controls (including BOM). Full-width digits, hyphens, periods and parentheses, Unicode hyphen, en dash and minus sign are recognized in free text and JSON; whole-column lookup still uses ASCII digits. ASCII spans retain their original boundaries beside full-width digits and every recognized Unicode separator. Unicode punctuation joins complete digit groups without discarding intervening full-width groups: subject 1234567 leaves ５５５－123－4567 and ５５５．123．4567 unchanged. Original ASCII matches remain eligible across width transitions and Unicode punctuation: subject 1234567 turns +44 ５５５ 123 4567 into +44 ５５５ [redacted]. Foreign-number protection is evaluated once per candidate within its tokenizer view and cannot suppress a match in the original ASCII view. A following ASCII subject remains eligible even after a supported, unsupported, short, zero, or four-or-more-digit prefix. A glued full-width plus keeps subject digits eligible after ASCII token glue, including full-width subject digits. Foreign-prefix protection ends at raw digit 15 within each view; candidates ending after it still use the existing boundary rules. Longer all-full-width groups remain intact. Subject 5551234567 leaves +44 555 123 4567 and %2B44 555 123 4567 unchanged, including after a line break; spaced plus prefixes do not protect the local span. Spaced prefixes remain outside replacement spans: + 1 555 123 4567 becomes + [redacted]. A spaced plus attached to any non-whitespace text does not suppress a following subject phone. Line breaks do not join a prefix to its digits or join digit groups, avoiding combinations across unrelated lines; review multiline values separately. Such a group blocks subsequent starts only while its digits through the candidate end total at most 15; beyond that, whitespace or parentheses permit subsequent starts. Leading 00 is canonicalized within a tested span but never blocks subsequent starts. Erasure recall takes priority: subject 5551234567 redacts the local span in 0044 555 123 4567 but leaves +44 555 123 4567 unchanged. NANP leading 1 is the exception: +1 555 123 4567, +15551234567, 1-555-123-4567, 1 555 123 4567, 1 (555) 123-4567, and %2B15551234567 all match subject 5551234567; subject +15551234567 or %2B15551234567 also matches 555-123-4567, while bare subject 15551234567 does not. A literal (0) group directly after an explicit country-code group is optional for matching: both the international sequence without that zero and the literal sequence including it can match. Thus +44 (0) 20 7946 0958 matches 442079460958 or 4402079460958, including spaced or full-width plus forms. Whole-column phone lookup compares canonical digits with only the same NANP leading-1 equivalence. Whole-column phone lookup does not recognize extensions: 555-123-4567x2 does not match subject 5551234567. In free text and JSON only, numeric attached x/ext phone extensions accept ASCII and full-width digits and are redacted with the base number: 555-123-4567x２ becomes [redacted]. Spaced extensions are not consumed: 555-123-4567 x5551234567 becomes [redacted] x5551234567 and retains the second copy. Free text cannot distinguish an extension from an identically shaped product code: SKU 1234567x2 is redacted for subject phone 1234567. Full-width letters bound ASCII subject spans but remain token glue around folded full-width digit spans, preserving full-width alphanumeric identifiers. Full-width extension letters are not consumed. ASCII token boundaries, including hash and underscore, remain unchanged.',
  );
});


it('preserves frozen-main ASCII spans beside full-width digits on every phone surface', () => {
  for (const join of ['', '-', ' ']) {
    for (const input of [`９${join}5551234567`, `5551234567${join}９`]) {
      const baseline = mainRedact(input, bag());
      expect(baseline).not.toBe(input);
      expect(mainMentions(input, [], bag().phones)).toBe(true);
      checkPhoneSurfaces(input, baseline);
    }
  }
  checkPhoneSurfaces('５５５１２３４５６７', '[redacted]');
  for (const input of ['９５５５１２３４５６７', '５５５１２３４５６７９']) checkPhoneSurfaces(input, input);
});

it('preserves frozen-main ASCII spans before full-width continuations on every phone surface', () => {
  for (const separator of ['－', '．']) {
    for (const tail of ['999', '９９９']) {
      const input = `5551234567${separator}${tail}`;
      const baseline = mainRedact(input, bag());
      expect(baseline).not.toBe(input);
      expect(mainMentions(input, [], bag().phones)).toBe(true);
      checkPhoneSurfaces(input, baseline);
    }
    const pure = `５５５${separator}１２３${separator}４５６７`;
    checkPhoneSurfaces(pure, '[redacted]');
    checkPhoneSurfaces(`${pure}${separator}９９９`, `${pure}${separator}９９９`);
  }
});

it('retains both trunk digit sequences wherever frozen main erases across all plus contexts', () => {
  let mainPositives = 0;
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const gap of ['', ' ', '\t', '\u00a0']) {
      for (const prefix of ['', '\n', '.', '電話']) {
        for (const phone of ['442079460958', '4402079460958']) {
          const input = `${prefix}${plus}${gap}44 (0) 20 7946 0958`;
          const subject = bag([phone]);
          const baseline = mainRedact(input, subject);
          if (baseline !== input || mainMentions(input, [], subject.phones)) {
            mainPositives += 1;
            const result = redactString(input, subject);
            expect(result).not.toBe(input);
            expect(mainRedact(result, subject)).toBe(result);
            checkPhoneSurfaces(input, `${prefix}${gap ? plus + gap : ''}[redacted]`, [phone]);
          }
          // The international sequence always matches, including new Unicode forms.
          if (phone === '442079460958') {
            checkPhoneSurfaces(input, `${prefix}${gap ? plus + gap : ''}[redacted]`, [phone]);
          }
          const neighbour = `${prefix}${plus}${gap}44 (0) 20 7946 0959`;
          checkPhoneSurfaces(neighbour, neighbour, [phone]);
        }
      }
    }
  }
  expect(mainPositives).toBeGreaterThan(60);
});

it('keeps BOM attached before every plus encoding on string JSON and discovery surfaces', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    const input = `\ufeff${plus} 12 555 123 4567`;
    const expected = `\ufeff${plus} 12 [redacted]`;
    expect(mainRedact(input, bag())).toBe(expected);
    expect(mainMentions(input, [], bag().phones)).toBe(true);
    checkPhoneSurfaces(input, expected);
  }
});


it('preserves foreign country-code suffixes when only the country digits are full-width', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const gap of ['', ' ', '\t']) {
      for (const code of ['４４', '４９', '８１', '９１']) {
        for (const prefix of ['', '\n', '電話: ']) {
          const input = `${prefix}${plus}${gap}${code} 555 123 4567`;
          const baseline = mainRedact(input, bag());
          expect(baseline).not.toBe(input);
          checkPhoneSurfaces(input, baseline);
        }
      }
    }
  }
});

it('retains frozen-main recall after a glued full-width plus on every phone surface', () => {
  const phone = ['555', '123', '4567'].join('');
  for (const prefix of ['', 'Call', '#', '_', '.', '(', '\n', 'Call\n', 'Call\r\n']) {
    const input = `${prefix}＋${phone}`;
    const subject = bag([phone]);
    const baseline = mainRedact(input, subject);
    expect(baseline).not.toBe(input);
    expect(mainMentions(input, [], subject.phones)).toBe(true);
    const expected = `${prefix}${/[A-Za-z#_]$/.test(prefix) ? '＋' : ''}[redacted]`;
    checkPhoneSurfaces(input, expected, [phone]);
    expect(mainRedact(expected, subject)).toBe(expected);
  }
});

it('maps foreign protection through digit fifteen inside a mixed-width group on every phone surface', () => {
  const phone = ['555', '123', '4567'].join('');
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const gap of ['', ' ', '\t', '\u00a0']) {
      for (const code of ['４４', '４9', '8１', '９１']) {
        for (const prefix of ['', '\n', 'Call: ']) {
          for (const leading of [0, 2, 3, 4]) {
            for (const trailing of [0, 1, 3, 4, 6]) {
              const before = `${prefix}${plus}${gap}${code} ${'９'.repeat(leading)}`;
              const after = '９'.repeat(trailing);
              const input = `${before}${phone}${after}`;
              // Candidate ends at digit 12, 14, 15, or 16 of the folded run.
              const expected = mainRedact(input, bag([phone]));
              expect(expected).not.toBe(input);
              checkPhoneSurfaces(input, expected, [phone]);
              checkPhoneSurfaces(`${input}; ${phone}`, `${expected}; [redacted]`, [phone]);
              // ASCII continuation still blocks candidates beyond digit 15.
              const longer = `${before}${phone}9${after}`;
              checkPhoneSurfaces(longer, longer, [phone]);
            }
          }
        }
      }
    }
  }
});


it('erases ambiguous spaced-plus prefixes on every phone surface without losing main recall', () => {
  for (const prefix of ['Seats 3 + 2 ', '+ 2 ', '+ 12 ', 'x + 12 ', '+ 0 ', '+ 3 ', '+ 8 ', '+ 9 ', '+ 11 ', '+ 42 ', '+ 99 ']) {
    for (const number of ['555-123-4567', '5551234567', '555 123 4567']) {
      const input = prefix + number;
      expect(mainRedact(input, bag())).toBe(`${prefix}[redacted]`);
      expect(mainMentions(input, [], bag().phones)).toBe(true);
      checkPhoneSurfaces(input, `${prefix}[redacted]`);
    }
  }
});

it('keeps the frozen oracle independent of live phone and alias helpers', () => {
  const subject = bag();
  const input = '555-123-4567';
  const baseline = mainRedact(input, subject);
  const receipt = mainReceipt(subject.subjectEmail, subject.subjectEmail);
  const fail = () => { throw new Error('Live helper reached by frozen oracle'); };
  const spies = [
    vi.spyOn(livePhone, 'phoneDigits').mockImplementation(fail),
    vi.spyOn(livePhone, 'phoneDigitVariants').mockImplementation(fail),
    vi.spyOn(liveAlias, 'normalizeSubjectEmail').mockImplementation(fail),
    vi.spyOn(liveAlias, 'anonymizeEmail').mockImplementation(fail),
    vi.spyOn(liveAlias, 'subjectLedgerKey').mockImplementation(fail),
  ];
  try {
    expect(mainRedact(input, subject)).toBe(baseline);
    expect(mainReceipt(subject.subjectEmail, subject.subjectEmail)).toBe(receipt);
    expect(mainEmailMatches(` ${subject.subjectEmail.toUpperCase()} `, [subject.subjectEmail])).toBe(true);
    expect(mainMentions(input, [], subject.phones)).toBe(true);
  } finally { spies.forEach(spy => spy.mockRestore()); }
});

it('retains frozen-main recall beside full-width ASCII letters on every phone surface', () => {
  for (const input of ['ＳＫＵ５５５１２３４５６７', 'Ｖ５５５１２３４５６７ｘ',
    'ＳＫＵ5551234567', '5551234567ｘ', '５５５１２３４５６７Ａ', 'Ａ＋５５５１２３４５６７']) {
    const expected = /[0-9]/.test(input) ? input.replace('5551234567', '[redacted]') : input;
    // Full-width alphanumeric tokens are not main-positive phone spans.
    checkPhoneSurfaces(input, expected);
  }
});

it('recognizes typographic phone punctuation with whole-token and neighbour controls', () => {
  for (const number of ['（555）123-4567', '555‐123‐4567', '555–123–4567', '555−123−4567',
    '（５５５）１２３‐４５６７', '（555）123–4567']) {
    checkPhoneSurfaces(number, '[redacted]');
    checkPhoneSurfaces(`電話${number}です`, '電話[redacted]です');
    for (const input of [`SKU${number.replace(/^[（(]/u, '')}`, `${number}x`, number.replace(/7|７/u, '8')]) {
      checkPhoneSurfaces(input, input);
    }
  }
  for (const separator of ['‐', '–', '−']) {
    const number = `555${separator}123${separator}4567`;
    for (const input of [`999${separator}${number}`, `${number}${separator}999`, `+44${separator}${number}`]) {
      checkPhoneSurfaces(input, input);
    }
  }
  for (const code of ['7', '33', '44', '49', '81', '91', '358']) {
    const foreign = `+ ${code} 555 123 4567`;
    checkPhoneSurfaces(foreign, mainRedact(foreign, bag()));
    checkPhoneSurfaces(foreign, '+ [redacted]', [`${code}5551234567`]);
  }
  for (const zero of ['(0)', '（0）', '（０）']) {
    for (const phone of ['442079460958', '4402079460958']) {
      checkPhoneSurfaces(`+44 ${zero} 20 7946 0958`, '[redacted]', [phone]);
    }
  }
});

it('tokenizes once and matches unaffected ASCII prose once despite an unrelated full-width character', () => {
  const text = `${'Room 246 802 4680; '.repeat(200)}555-123-4567`;
  const measure = (input: string) => {
    const tokens = vi.spyOn(String.prototype, 'matchAll');
    const slices = vi.spyOn(String.prototype, 'slice');
    try {
      expect(redactString(input, bag())).toBe(input.replace('555-123-4567', '[redacted]'));
      return [tokens.mock.contexts.filter(value => value === input).length,
        slices.mock.contexts.filter(value => value === input).length];
    } finally { tokens.mockRestore(); slices.mockRestore(); }
  };
  const plain = measure(text);
  expect(plain[0]).toBe(1);
  expect(measure(`${text}; unrelated ＋`)).toEqual(plain);
});

it('recovers literal trunks only on trunk-bearing runs for every subject variant', () => {
  const text = 'Room 246 802 4680; 555-123-4567';
  const measure = (input: string) => {
    const slices = vi.spyOn(String.prototype, 'slice');
    try {
      const subject = bag(['5551234567', '4402079460958']);
      expect(redactString(input, subject)).toBe(input.replace('555-123-4567', '[redacted]').replace('+44 (0) 20 7946 0958', '[redacted]'));
      // Only count work on the unchanged, trunk-free first run.
      return slices.mock.calls.filter((args, index) => slices.mock.contexts[index] === input &&
        args[0] !== undefined && args[0] >= 5 && args[0] < 17 && args[1] !== undefined && args[1] < 17).length;
    } finally { slices.mockRestore(); }
  };
  const plain = measure(text);
  expect(plain).toBeGreaterThan(0);
  expect(measure(`${text}; +44 (0) 20 7946 0958`)).toBe(plain);
});


it('keeps both digit widths eligible after a glued full-width plus', () => {
  for (const prefix of ['Call', '#', '_']) {
    for (const number of ['5551234567', '５５５１２３４５６７', '555１２３4567']) {
      checkPhoneSurfaces(`${prefix}＋${number}`, `${prefix}＋[redacted]`);
    }
  }
  for (const prefix of ['Ａ', 'ｚ']) {
    for (const number of ['5551234567', '５５５１２３４５６７', '９5551234567']) {
      const input = `${prefix}＋${number}`;
      const expected = number === '５５５１２３４５６７' ? input
        : `${prefix}${number.startsWith('９') ? '＋９' : ''}[redacted]`;
      checkPhoneSurfaces(input, expected);
    }
  }
});

it('keeps initial subject digits eligible before a width transition after full-width plus', () => {
  const input = '＋5551234567９';
  expect(mainRedact(input, bag())).not.toBe(input);
  expect(mainMentions(input, [], bag().phones)).toBe(true);
  checkPhoneSurfaces(input, '[redacted]９');
  for (const foreign of ['＋４４ 5551234567', '＋44 5551234567', '＋ ４４ 5551234567']) {
    const baseline = mainRedact(foreign, bag());
    expect(baseline).not.toBe(foreign);
    checkPhoneSurfaces(foreign, baseline);
  }
});


it('preserves frozen-main recall on both sides of every Unicode dash on all phone surfaces', () => {
  for (const dash of ['‐', '–', '−']) {
    for (const number of ['5551234567', '555 123 4567', '555-123-4567', '555.123.4567']) {
      for (const gap of ['', ' ', '-', '.']) {
        for (const input of [`${number}${gap}${dash}999`, `999${dash}${gap}${number}`]) {
          const baseline = mainRedact(input, bag());
          expect(baseline).not.toBe(input);
          checkPhoneSurfaces(input, baseline);
        }
      }
    }
  }
});

it('retains conservative recall after spaced plus prefixes regardless of calling code', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const prefix of ['', 'Seats 40 ', '\n', 'Note\r\n', 'Note\u2028']) {
      for (const group of ['1000', '0044', '1234', '1200', '2024', '000044']) {
        for (const number of ['5551234567', '555 123 4567', '555-123-4567']) {
          const input = `${prefix}${plus} ${group} ${number}`;
          const baseline = mainRedact(input, bag());
          expect(baseline).not.toBe(input);
          checkPhoneSurfaces(input, baseline);
          const neighbour = input.replace(/7$/u, '8');
          checkPhoneSurfaces(neighbour, neighbour);
        }
      }
    }
  }
});

it('preserves frozen-main recall after full-width non-calling-code prefixes on all phone surfaces', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const before of ['', ' ', '\t']) {
      for (const after of ['', ' ', '-']) {
        for (const code of ['５', '９', '１２', '００４４']) {
          for (const number of ['5551234567', '555-123-4567']) {
            const input = `${plus}${before}${code}${after}${number}`;
            const baseline = mainRedact(input, bag());
            expect(baseline).not.toBe(input);
            checkPhoneSurfaces(input, baseline);
          }
        }
      }
    }
  }
});

it('retains conservative recall after mixed-width first groups on every phone surface', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const prefix of ['', '.', '\n']) {
      for (const gap of ['', ' ', '\t']) {
        for (const code of ['１', '７', '２０', '４４']) {
          for (const number of ['5551234567', '555-123-4567', '555 123 4567']) {
            // Glued subject groups and intervening digits must not turn a
            // supported leading wide segment into run-wide country protection.
            for (const extra of ['', '0 ', '00\t', '000 ', '0９', '0９-', '0９ ']) {
              const input = `${prefix}${plus}${gap}${code}${extra}${number}`;
              const subject = bag();
              const baseline = mainRedact(input, subject);
              expect(baseline).not.toBe(input);
              expect(mainMentions(input, [], subject.phones)).toBe(true);
              // The existing NANP equivalence also consumes its wide prefix.
              const expected = code === '１' && extra === ''
                ? `${prefix}${gap ? plus + gap : ''}[redacted]` : baseline;
              expect(mainRedact(expected, subject)).toBe(expected);
              checkPhoneSurfaces(input, expected);
              const neighbour = input.replace(/7$/u, '8');
              checkPhoneSurfaces(neighbour, neighbour);
            }
          }
        }
      }
    }
  }
});

it('redacts subject spans after complete mixed-width calling codes like frozen main', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const prefix of ['', '.', '\n']) {
      for (const code of ['７', '２0', '４4', '4４', '３5８']) {
        const input = `${prefix}${plus}${code} 5551234567`;
        expect(mainRedact(input, bag())).not.toBe(input);
        checkPhoneSurfaces(input, mainRedact(input, bag()));
      }
      for (const code of ['１', '５', '９', '１2', '４2', '００４４']) {
        const input = `${prefix}${plus}${code} 5551234567`;
        // NANP is an equivalence, while the other prefixes are unsupported.
        const expected = code === '１' ? `${prefix}[redacted]` : mainRedact(input, bag());
        expect(expected).not.toBe(input);
        checkPhoneSurfaces(input, expected);
      }
    }
  }
});

it('restores frozen-main ASCII recall beside full-width labels and extension letters', () => {
  for (const label of ['ＴＥＬ', 'ＳＫＵ', 'Ａ', '']) {
    for (const number of ['5551234567', '555-123-4567']) {
      for (const tail of ['', 'ｘ12', 'ｅｘｔ12', 'Ａ', 'x99Ａ', 'ext.23ｚ']) {
        const input = `${label}${number}${tail}`;
        const baseline = mainRedact(input, bag());
        expect(baseline).not.toBe(input);
        checkPhoneSurfaces(input, baseline);
      }
    }
  }
});


it('matches an unrelated subject extension only once inside a trunk-bearing run', () => {
  const input = '+44 (0) 20 7946 0958 555-123-4567x2';
  const result = redactString(input, bag());
  expect(result).toBe('+44 (0) 20 7946 0958 [redacted]');
  expect(result.match(/\[redacted\]/g)).toHaveLength(1);
  checkPhoneSurfaces(input, result);
});


it('does not extend main country protection across new Unicode boundaries without a supported code', () => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const gap of ['‐', '–', '−', '－', '．', '９', '（', '）']) {
      const input = `${plus}1000${gap}5551234567`;
      const baseline = mainRedact(input, bag());
      expect(baseline).not.toBe(input);
      checkPhoneSurfaces(input, baseline);
    }
  }
  const input = '＋1000 5551234567';
  checkPhoneSurfaces(input, mainRedact(input, bag()));
});


it('retains literal trunk erasure when zero-prefix canonicalization changes parity', () => {
  for (const zeros of ['0', '000']) {
    for (const plus of ['+', '%2B', '＋']) {
      const input = `${plus}${zeros} (0) 555-123-4567`;
      checkPhoneSurfaces(input, '[redacted]');
    }
  }
});

it('allows the optional trunk digit beyond the zero-prefix raw budget on all phone surfaces', () => {
  for (const phone of ['442079460958', '4402079460958']) {
    for (const plus of ['+', '%2B', '%2b', '＋']) {
      for (const prefix of ['', '.', '\n']) {
        for (const zeros of ['00', '0000']) {
          const input = `${prefix}${plus}${zeros}44 (0) 20 7946 0958`;
          const subject = bag([phone]);
          const baseline = mainRedact(input, subject);
          // Frozen main omits the trunk only for its ASCII plus encodings.
          const mainPositive = (plus !== '＋') === (phone === '442079460958');
          if (mainPositive) expect(baseline).not.toBe(input);
          else expect(baseline).toBe(input);
          expect(mainMentions(input, [], subject.phones)).toBe(mainPositive);
          checkPhoneSurfaces(input, `${prefix}[redacted]`, [phone]);
          const neighbour = input.replace(/8$/u, '9');
          checkPhoneSurfaces(neighbour, neighbour, [phone]);
        }
      }
    }
  }
});


const recallSurfaces = ['string', 'JSON key', 'nested JSON', 'owned metadata',
  'string discovery', 'key discovery', 'nested discovery'] as const;
function checkFrozenSurface(input: string, surface: typeof recallSurfaces[number], positive: boolean) {
  const subject = bag();
  const baseline = mainRedact(input, subject);
  if (positive) expect(baseline).not.toBe(input);
  else expect(baseline).toBe(input);
  expect(mainMentions(input, [], subject.phones)).toBe(positive);
  const key = { [input]: null };
  const nested = { nested: [input] };
  let before: unknown = input;
  let after: unknown;
  switch (surface) {
    case 'string discovery':
      expect(valueMentionsSubject(input, [], subject.phones)).toBe(positive); return;
    case 'key discovery':
      expect(valueMentionsSubject(key, [], subject.phones)).toBe(positive); return;
    case 'nested discovery':
      expect(valueMentionsSubject(nested, [], subject.phones)).toBe(positive); return;
    case 'string': after = redactString(input, subject); break;
    case 'JSON key':
    case 'nested JSON':
    case 'owned metadata': {
      const spec = COVERAGE_MODELS.find(item => item.model === 'KarmaLedgerEntry')!;
      before = surface === 'JSON key' ? key : surface === 'nested JSON' ? nested : { [input]: nested };
      const delta = planErasure(spec, { id: 'row-1', clerkUserId: `erased.${'a'.repeat(64)}`, metadata: before },
        { owned: true }, subjectCoverageContext({ subjectEmail: subject.subjectEmail, phones: [...subject.phones], clerkIds: [] }));
      after = delta.metadata ?? before;
    }
  }
  if (positive) expect(after).not.toStrictEqual(before);
  else expect(after).toStrictEqual(before);
  expect(mainMentions(after, [], subject.phones)).toBe(false);
}

it.each(recallSurfaces)('retains frozen recall across supported-code Unicode boundaries on %s', (surface) => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const prefix of ['', '\n', '.']) {
      for (const space of ['', ' ']) {
        for (const code of ['1', '7', '44', '358', '1000']) {
          for (const separator of ['‐', '–', '−', '－', '．', '（', '）']) {
            for (const gap of ['', ' ']) {
              for (const number of ['5551234567', '555-123-4567']) {
                const input = `${prefix}${plus}${space}${code}${gap}${separator}${number}`;
                checkFrozenSurface(input, surface, true);
                checkFrozenSurface(input.replace(/7$/u, '8'), surface, false);
              }
            }
          }
        }
      }
    }
  }
});

it.each(recallSurfaces)('retains frozen recall after mixed-width calling codes on %s', (surface) => {
  for (const plus of ['+', '%2B', '%2b', '＋']) {
    for (const prefix of ['', '\n', '.']) {
      for (const space of ['', ' ']) {
        for (const code of ['４4', '４４', '３5８', '７']) {
          for (const extra of ['', '0 ']) {
            for (const number of ['5551234567', '555-123-4567']) {
              const input = `${prefix}${plus}${space}${code} ${extra}${number}`;
              checkFrozenSurface(input, surface, true);
              checkFrozenSurface(input.replace(/7$/u, '8'), surface, false);
            }
          }
        }
      }
      for (const code of ['44', ' 44']) {
        for (const extra of ['', '0 ']) {
          const input = `${prefix}＋${code} ${extra}5551234567`;
          checkFrozenSurface(input, surface, true);
          checkFrozenSurface(input.replace(/7$/u, '8'), surface, false);
        }
      }
    }
  }
  // Only complete ASCII neighbours that the independent oracle preserves.
  for (const input of ['+44 5551234567', '%2B44 5551234567', '%2b358 5551234567', '+7 5551234567']) {
    checkFrozenSurface(input, surface, false);
  }
});

const unicodePhoneForms = [
  ['Unicode hyphen', '555‐123‐4567'], ['en dash', '555–123–4567'],
  ['minus sign', '555−123−4567'], ['full-width hyphen', '555－123－4567'],
  ['full-width period', '555．123．4567'], ['full-width parentheses', '555（123）4567'],
  ['mixed punctuation', '555‐（123）．4567'],
] as const;

function checkUnicodeSurface(input: string, expected: string, surface: typeof recallSurfaces[number], phones = ['5551234567']) {
  const subject = bag(phones);
  const key = { [input]: null };
  const nested = { nested: [input] };
  if (surface.endsWith('discovery')) {
    const value = surface === 'key discovery' ? key : surface === 'nested discovery' ? nested : input;
    expect(valueMentionsSubject(value, [], subject.phones)).toBe(input !== expected);
  } else if (surface === 'string') {
    expect(redactString(input, subject)).toBe(expected);
  } else {
    const before = surface === 'JSON key' ? key : surface === 'nested JSON' ? nested : { [input]: nested };
    const after = surface === 'JSON key' ? { [expected]: null } : surface === 'nested JSON'
      ? { nested: [expected] } : { [expected]: { nested: [expected] } };
    const spec = COVERAGE_MODELS.find(item => item.model === 'KarmaLedgerEntry')!;
    const delta = planErasure(spec, { id: 'row-1', clerkUserId: `erased.${'a'.repeat(64)}`, metadata: before },
      { owned: true }, subjectCoverageContext({ subjectEmail: subject.subjectEmail, phones: [...subject.phones], clerkIds: [] }));
    expect(delta.metadata ?? before).toStrictEqual(after);
  }
}

it.each(recallSurfaces.flatMap(surface => unicodePhoneForms.map(([label, number]) => [label, surface, number] as const)))(
  'joins %s beside unrelated wide digits on %s', (_label, surface, number) => {
    for (const input of [`９${number}`, `${number}９`, `９${number}９`]) {
      const baseline = mainRedact(input, bag());
      if (baseline !== input || mainMentions(input, [], bag().phones)) checkFrozenSurface(input, surface, true);
      const expected = input.replace(number, '[redacted]');
      checkUnicodeSurface(input, expected, surface);
      expect(mainMentions(expected, [], bag().phones)).toBe(false);
      const neighbour = input.replace('4567', '4568');
      checkUnicodeSurface(neighbour, neighbour, surface);
    }
  },
);

it.each(unicodePhoneForms)('joins %s in ASCII subject spans beside full-width digits', (_label, number) => {
  checkPhoneSurfaces(`９${number}`, '９[redacted]');
  checkPhoneSurfaces(`${number}９`, '[redacted]９');
});

it('erases the reported wide-digit Unicode-hyphen phone regression', () => {
  checkPhoneSurfaces('９555‐123‐4567', '９[redacted]');
});

it('bounds Unicode-joined ASCII scanning while preserving foreign neighbours', () => {
  const chunk = '９555（123）‐4567９; foreign: +44 555 123 4567; ';
  for (const size of [200, 400, 800]) {
    const input = chunk.repeat(size);
    const subject = bag();
    const tokens = vi.spyOn(String.prototype, 'matchAll');
    const slices = vi.spyOn(String.prototype, 'slice');
    try {
      expect(redactString(input, subject)).toBe(chunk.replace('555（123）‐4567', '[redacted]').repeat(size));
      expect(valueMentionsSubject(input, [], subject.phones)).toBe(true);
      expect(tokens.mock.contexts.filter(value => value === input).length).toBe(2);
      const scanned = slices.mock.calls.reduce((total, args, index) => {
        if (slices.mock.contexts[index] !== input) return total;
        return total + 1 + (args[1] ?? input.length) - (args[0] ?? 0);
      }, 0);
      expect(scanned).toBeLessThan(input.length * 12);
    } finally { tokens.mockRestore(); slices.mockRestore(); }
  }
});


it.each(['ＳＫＵ５５５１２３４５６７', 'Ｖ５５５１２３４５６７ｘ', '５５５１２３４５６７Ａ'])(
  'preserves full-width product identifiers across discovery and erasure: %s', (input) => {
    expect(mainRedact(input, bag())).toBe(input);
    checkPhoneSurfaces(input, input);
    for (const [, number] of unicodePhoneForms) {
      checkPhoneSurfaces(`９${number}`, '９[redacted]');
      checkPhoneSurfaces(`ＴＥＬ${number}ｘ`, 'ＴＥＬ[redacted]ｘ');
    }
  },
);

it('retains frozen recall in mixed-width foreign local parts and genuine subject spans', () => {
  const phone = '1234567';
  checkPhoneSurfaces('+44 ５５５ 123 4567', '+44 ５５５ [redacted]', [phone]);
  for (const plus of ['+', '%2B', '%2b']) {
    for (const code of ['7', '44', '358']) {
      for (const prefix of ['', '.', '電話: ', '\n']) {
        for (const local of ['５５５ 123 4567', '５5５ 123 4567', '５５５ １２３ 4567']) {
          const input = `${prefix}${plus}${code} ${local}`;
          const expected = mainRedact(input, bag([phone]));
          checkPhoneSurfaces(input, expected, [phone]);
          checkPhoneSurfaces(`${input}; ${phone}`, `${expected}; [redacted]`, [phone]);
          checkPhoneSurfaces(input, `${prefix}[redacted]`, [`${code}555${phone}`]);
        }
      }
    }
  }
  // Width changes in the code, spaced pluses, token glue and Unicode joins
  // retain the conservative ASCII recall boundary; only the local part folds.
  for (const prefix of ['+４４ ', '+4４ ', '＋44 ', '+ 44 ', 'Call+44 ', '+44‐']) {
    const input = `${prefix}５５５ 123 4567`;
    checkPhoneSurfaces(input, `${prefix}５５５ [redacted]`, [phone]);
  }
  for (const leading of [6, 7]) {
    const input = `+44 ${'５'.repeat(leading)} 123 4567`;
    const expected = `+44 ${'５'.repeat(leading)} [redacted]`;
    expect(mainRedact(input, bag([phone]))).toBe(expected);
    checkPhoneSurfaces(input, expected, [phone]);
  }
  for (const leading of [6, 7]) {
    for (const trailing of ['', '９９９９']) {
      const prefix = `+44 ${'５'.repeat(leading)}`;
      const input = `${prefix}${phone}${trailing}`;
      const expected = `${prefix}[redacted]${trailing}`;
      expect(mainRedact(input, bag([phone]))).toBe(expected);
      checkPhoneSurfaces(input, expected, [phone]);
    }
  }
  for (const input of ['+44 ５５５ 12345678', '+44 ５５５ 1234567x', 'SKU1234567']) {
    checkPhoneSurfaces(input, input, [phone]);
  }
});

it('skips candidate string allocation for unequal canonical lengths', () => {
  // All whole-group candidates, including optional-trunk variants, are shorter
  // than this subject. Count allocating string operations on combined candidates,
  // independently of which slicing API or matching strategy is used.
  for (const size of [100, 200, 400]) {
    const input = '2468 0246 8024; +44 (0) 2468 0246; '.repeat(size);
    const subject = bag(['98765432109876']);
    const spies = [vi.spyOn(String.prototype, 'slice'), vi.spyOn(String.prototype, 'substring'),
      vi.spyOn(String.prototype, 'replace')];
    let allocations = 0;
    try {
      expect(redactString(input, subject)).toBe(input);
      expect(valueMentionsSubject(input, [], subject.phones)).toBe(false);
      for (const spy of spies) {
        allocations += spy.mock.contexts.filter(value => typeof value === 'string' &&
          /^[0-9]{5,13}$/.test(value)).length;
      }
    } finally { spies.forEach(spy => spy.mockRestore()); }
    expect(allocations).toBe(0);
  }
});

const roundSevenWidths = [
  ['wide local groups', '+44 ５５５ 123 4567'],
  ['encoded lowercase and adjacent widths', '%2b7 ５５５1234567'],
  ['encoded uppercase', '%2B44 ５５５ 123 4567'],
  ['unsupported code', '+999 ５５５ 1234567'],
  ['long first group', '+1234 ５ 1234567'],
  ['short code', '+2 ５５５ 123 4567'],
  ['zero prefix', '+00 ５５５ 1234567'],
  ['wide then narrow local group', '+44 ５55 1234567'],
  ['narrow then wide local group', '+44 55５1234567'],
] as const;
it.each(recallSurfaces.flatMap(surface => roundSevenWidths.map(([label, input]) => [label, surface, input] as const)))(
  'restores round-seven frozen recall for %s on %s', (_label, surface, input) => {
    const phones = ['1234567'];
    const subject = bag(phones);
    const expected = mainRedact(input, subject);
    expect(expected === input).toBe(false);
    expect(mainMentions(input, [], subject.phones)).toBe(true);
    expect(mainMentions({ [input]: null }, [], subject.phones)).toBe(true);
    expect(mainMentions({ nested: [input] }, [], subject.phones)).toBe(true);
    checkUnicodeSurface(input, expected, surface, phones);
    checkUnicodeSurface(`${input}; ${phones[0]}`, `${expected}; [redacted]`, surface, phones);
    const neighbour = input.replace(/7$/, '8');
    checkUnicodeSurface(neighbour, neighbour, surface, phones);
  },
);

it.each(recallSurfaces)('settles round-seven compact Unicode-dash reports against the frozen oracle on %s', surface => {
  for (const plus of ['+', '%2B', '%2b']) {
    for (const dash of ['‐', '–', '−']) {
      for (const gap of [' ', dash]) {
        const input = `${plus}44${gap}555${dash}123${dash}4567`;
        // The frozen tokenizer splits at each Unicode dash: these exact
        // reports are precision controls, not frozen-positive subject spans.
        expect(mainRedact(input, bag())).toBe(input);
        expect(mainMentions(input, [], bag().phones)).toBe(false);
        checkUnicodeSurface(input, input, surface);
        checkUnicodeSurface(`${input}; 5551234567`, `${input}; [redacted]`, surface);
      }
      // A complete ASCII suffix across the prefix boundary IS frozen-positive.
      const input = `${plus}44${dash}555-123-4567`;
      const expected = mainRedact(input, bag());
      expect(expected === input).toBe(false);
      expect(mainMentions(input, [], bag().phones)).toBe(true);
      checkUnicodeSurface(input, expected, surface);
    }
  }
  for (const input of ['+44 5551234567', 'ＳＫＵ５５５１２３４５６７']) {
    expect(mainRedact(input, bag())).toBe(input);
    checkUnicodeSurface(input, input, surface);
    checkUnicodeSurface(`${input}; 5551234567`, `${input}; [redacted]`, surface);
  }
});

it.each(recallSurfaces)('bounds foreign protection to frozen ASCII runs through width transitions on %s', surface => {
  for (const plus of ['+', '%2B', '%2b']) {
    for (const code of ['7', '44', '358', '999', '1234', '2', '00']) {
      for (const local of ['５５５ ', '５５５', '５55 ', '55５', '５５５５５５ ', '５５５５５５５ ']) {
        for (const number of ['1234567', '123 4567', '123-4567']) {
          const input = `${plus}${code} ${local}${number}`;
          const phones = ['1234567'];
          const expected = mainRedact(input, bag(phones));
          expect(expected === input).toBe(false);
          expect(mainMentions(input, [], phones)).toBe(true);
          checkUnicodeSurface(input, expected, surface, phones);
        }
      }
    }
    // A transition after the candidate cannot erase existing ASCII protection.
    const input = `${plus}44 5551234567９`;
    expect(mainRedact(input, bag())).toBe(input);
    checkUnicodeSurface(input, input, surface);
  }
});

it.each([['full-width hyphen', '－'], ['full-width period', '．']])(
  'keeps a complete mixed-width number joined by %s without erasing only its tail', (_label, join) => {
    const input = `５５５${join}123${join}4567`;
    expect(mainRedact(input, bag(['1234567']))).toBe(input);
    checkPhoneSurfaces(input, input, ['1234567']);
    checkPhoneSurfaces(`${input}; 1234567`, `${input}; [redacted]`, ['1234567']);
    checkPhoneSurfaces(input, '[redacted]');
    checkPhoneSurfaces(`123${join}4567${join}５５５`, `123${join}4567${join}５５５`, ['1234567']);
    checkPhoneSurfaces(`+44 ${input}`, `+44 ${input}`);
    checkPhoneSurfaces(`+44 ${input}`, '[redacted]', ['445551234567']);
    checkPhoneSurfaces('ＳＫＵ５５５１２３４５６７', 'ＳＫＵ５５５１２３４５６７');
    checkPhoneSurfaces(`９555${join}123${join}4567`, '９[redacted]');
  },
);

it.each(['x２', 'X２3', 'ext２', 'ext.２３'])(
  'erases and discovers the whole subject phone with an attached full-width numeric extension %s', extension => {
    checkPhoneSurfaces(`555-123-4567${extension}`, '[redacted]');
    checkPhoneSurfaces(`５５５－１２３－４５６７${extension}`, '[redacted]');
    checkPhoneSurfaces(`555-123-4568${extension}`, `555-123-4568${extension}`);
    checkPhoneSurfaces(`SKU5551234567${extension}`, `SKU5551234567${extension}`);
  },
);

it('keeps ASCII fast-path outputs identical across redaction, discovery, JSON and owned metadata', () => {
  for (const input of ['555-123-4567', '+44 555 123 4567', '%2B44 5551234567',
    '+44 555 123 4567; 5551234567', '555-123-4567x2', 'SKU5551234567', '555-123-4568']) {
    const expected = mainRedact(input, bag());
    checkPhoneSurfaces(input, expected);
    // Unrelated Unicode parentheses select the separator view without changing phone boundaries.
    checkPhoneSurfaces(`電話（情報）: ${input}`, `電話（情報）: ${expected}`);
    checkPhoneSurfaces(`電話: ${input}`, `電話: ${expected}`);
  }
});

it('avoids duplicate group normalization for ASCII leaves and Unicode prose without Unicode separators', () => {
  for (const prefix of ['', '電話: ']) {
    const input = `${prefix}555-123-4567; +44 555 123 4567`;
    const exec = vi.spyOn(RegExp.prototype, 'exec');
    let normalizations = 0;
    try {
      expect(redactString(input, bag())).toBe(`${prefix}[redacted]; +44 555 123 4567`);
      expect(valueMentionsSubject(input, [], bag().phones)).toBe(true);
      normalizations = exec.mock.contexts.filter(regex => regex instanceof RegExp && regex.source === '^0*').length;
    } finally { exec.mockRestore(); }
    // Seven groups per call; alternative implementations may need fewer.
    expect(normalizations).toBeLessThanOrEqual(14);
  }
});
