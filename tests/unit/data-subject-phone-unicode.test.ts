/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { redactString, valueMentionsSubject } from '@/lib/data-subject-rights/redact';
import { redactString as mainRedact, valueMentionsSubject as mainMentions } from '../fixtures/data-subject-rights/main-redact';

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
        // A word separated from a real country code does not change its intent.
        const neighbour = `${word}: ${plus}${space}44 ${digits}`;
        expect(redactString(neighbour, subject)).toBe(neighbour);
        expect(valueMentionsSubject(neighbour, [], subject.phones)).toBe(false);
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
    expect(redactString(text, subject)).toBe(text);
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
  }
  for (const text of ['4156283471962', '415-628-3471-962']) {
    const overlapping = bag(['4156283471', '6283471962']);
    expect(redactString(text, overlapping)).toBe(text);
    expect(valueMentionsSubject(text, [], overlapping.phones)).toBe(false);
  }
  for (const prefix of ['+', '%2B', '＋']) {
    for (const country of ['44', '49', '81', '91']) {
      const text = `${prefix} ${wide(country)} ５５５ １２３ ４５６７`;
      expect(redactString(text, subject)).toBe(text);
      expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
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

it('never loses main recall across a seeded generated corpus of subject-containing free text', () => {
  let state = 491579;
  const next = (size: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % size;
  };
  const failures: number[] = [];
  let compared = 0;
  for (let index = 0; index < 12000; index += 1) {
    const digits = `${2 + next(8)}${Array.from({ length: 9 }, () => next(10)).join('')}`;
    const subject = bag([digits]);
    const separators = [' ', '\t', '\u00a0', '\u2003', '-', '.'];
    const separator = separators[next(separators.length)]!;
    const forms = [digits, `${digits.slice(0, 3)}${separator}${digits.slice(3, 6)}${separator}${digits.slice(6)}`,
      `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`, `+1 ${digits}`, `00 ${digits}`];
    const word = words[next(words.length)]![1];
    // Free prose attached to a plus is deliberately distinct from a real
    // foreign country code. Those intentional main corrections have mirrors above.
    const contexts = ['', `${word}+ 12 `, `${word}%2B\t12 `, `${word}: `, 'Call ', 'ticket 0042 '];
    const tails = [' today', '; neighbour: 555-987-6543', '\nnext line', 'です', ' (24 hours)'];
    const text = `${contexts[next(contexts.length)]}${forms[next(forms.length)]}${tails[next(tails.length)]}`;
    const baseline = mainRedact(text, subject);
    if (!mainMentions(text, [], subject.phones) || baseline === text) continue;
    compared += 1;
    if (!valueMentionsSubject(text, [], subject.phones) || redactString(text, subject) !== baseline) failures.push(index);
  }
  expect(compared).toBeGreaterThan(10000);
  expect(failures).toEqual([]);
});

it('preserves generated foreign neighbours across width, prefix and separator variants', () => {
  for (let index = 0; index < 2000; index += 1) {
    const digits = `555${String(index).padStart(7, '0')}`;
    const subject = bag([digits]);
    const code = ['44', '49', '81', '91'][index % 4];
    const plus = ['+', '%2B', '%2b', '＋'][Math.floor(index / 4) % 4];
    const space = [' ', '\t', '\u00a0', '\u2003'][Math.floor(index / 16) % 4];
    const number = `${code}${space}${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
    const text = `${words[index % words.length]![1]}: ${plus}${space}${index % 2 ? wide(number) : number}`;
    expect(redactString(text, subject) === text).toBe(true);
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
  }
});
