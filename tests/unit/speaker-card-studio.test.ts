/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  SPEAKER_CARD_NAME_SIZE_DEFAULT,
  SPEAKER_CARD_ROLE_LINE_WARN_CHARS,
  buildSpeakerCardQaReport,
  buildSpeakerCardStudioRow,
  defaultExportSelection,
  evaluateSpeakerCardQa,
  isSpeakerCardCfpStatus,
  isSpeakerCardExportable,
  isSpeakerCardSessionType,
  selectCardsForExport,
  speakerCardExportFilename,
  speakerCardQaStatus,
  speakerCardSetNameSizesConsistent,
  uniqueSpeakerCardExportFilenames,
  type SpeakerCardFinding,
  type SpeakerCardStudioRow,
} from '@/lib/speaker-card-studio';
import { speakerCardNameFontSize } from '@/lib/speaker-share';

const ORIGIN = 'https://demo.conference-os.example';

function qa(overrides: Partial<Parameters<typeof evaluateSpeakerCardQa>[0]> = {}) {
  return evaluateSpeakerCardQa({
    speakerName: 'Ada Lovelace',
    speakerTitle: 'Chief Scientist',
    speakerCompany: 'Analytical Engines',
    speakerPhoto: '/avatars/space-jam/ada-lovelace.webp',
    sessionTitle: 'On Computable Numbers',
    sessionId: 'sess_ada',
    isPublished: true,
    schedulePublished: true,
    publicOrigin: ORIGIN,
    ...overrides,
  });
}

function codes(findings: SpeakerCardFinding[]) {
  return findings.map((finding) => finding.code);
}

function row(
  overrides: Partial<SpeakerCardStudioRow> & Pick<SpeakerCardStudioRow, 'id'>,
): SpeakerCardStudioRow {
  return {
    sessionId: overrides.sessionId ?? overrides.id,
    speakerName: 'Ada Lovelace',
    speakerTitle: 'Chief Scientist · Analytical Engines',
    sessionTitle: 'On Computable Numbers',
    speakerPhoto: '/avatars/space-jam/ada-lovelace.webp',
    cardImageUrl: `/api/og/speaker-card?eventSlug=orbital&sessionId=${overrides.sessionId ?? overrides.id}`,
    downloadName: 'orbital-ada-lovelace.png',
    isPublished: true,
    findings: [],
    qaStatus: 'pass',
    ...overrides,
  };
}

describe('speaker card studio QA (#1049)', () => {
  it('uses the same default name size the renderer does', () => {
    expect(speakerCardNameFontSize('Ada Lovelace')).toBe(
      SPEAKER_CARD_NAME_SIZE_DEFAULT,
    );
    expect(speakerCardNameFontSize('Prof. Comet Ashford')).toBe(
      SPEAKER_CARD_NAME_SIZE_DEFAULT,
    );
  });

  it('produces no findings for a clean published speaker', () => {
    const findings = qa();
    expect(findings).toEqual([]);
    expect(speakerCardQaStatus(findings)).toBe('pass');
  });

  it('flags a missing headshot', () => {
    expect(codes(qa({ speakerPhoto: null }))).toContain('missing_headshot');
    expect(codes(qa({ speakerPhoto: '   ' }))).toContain('missing_headshot');
    expect(speakerCardQaStatus(qa({ speakerPhoto: null }))).toBe('warn');
  });

  it('flags a headshot the renderer will refuse to composite', () => {
    const findings = qa({
      speakerPhoto: 'https://api.dicebear.com/9.x/bottts/png?seed=Ada',
    });
    expect(codes(findings)).toEqual(['missing_headshot']);
    expect(findings[0]?.message).toMatch(/same-origin/i);
  });

  it('flags a missing speaker name as a fail', () => {
    const findings = qa({ speakerName: null });
    expect(codes(findings)).toContain('missing_name');
    expect(speakerCardQaStatus(findings)).toBe('fail');
    expect(codes(qa({ speakerName: '   ' }))).toContain('missing_name');
  });

  it('flags an overlong name that cannot keep the roster’s fixed size', () => {
    const long = 'Dr. Nebula Vex Extra Long Name';
    expect(speakerCardNameFontSize(long)).toBeLessThan(
      SPEAKER_CARD_NAME_SIZE_DEFAULT,
    );
    const findings = qa({ speakerName: long });
    expect(codes(findings)).toContain('overlong_name');
    expect(speakerCardQaStatus(findings)).toBe('warn');
  });

  it('does not flag Prof. Comet Ashford as overlong', () => {
    expect(codes(qa({ speakerName: 'Prof. Comet Ashford' }))).not.toContain(
      'overlong_name',
    );
  });

  it('flags a missing job title / organization line', () => {
    const findings = qa({ speakerTitle: null, speakerCompany: null });
    expect(codes(findings)).toContain('missing_title');
    expect(speakerCardQaStatus(findings)).toBe('warn');
  });

  it('flags an overlong job-title line', () => {
    const title = 'A'.repeat(SPEAKER_CARD_ROLE_LINE_WARN_CHARS + 1);
    const findings = qa({ speakerTitle: title, speakerCompany: null });
    expect(codes(findings)).toContain('overlong_title');
  });

  it('flags an overlong talk title at the renderer’s smallest size', () => {
    const title = 'X'.repeat(91);
    const findings = qa({ sessionTitle: title });
    expect(codes(findings)).toContain('overlong_title');
  });

  it('flags a missing session (no session id)', () => {
    const findings = qa({ sessionId: null });
    expect(codes(findings)).toContain('missing_session');
    expect(speakerCardQaStatus(findings)).toBe('fail');
  });

  it('flags a missing session title', () => {
    const findings = qa({ sessionTitle: '   ' });
    expect(codes(findings)).toContain('missing_session');
    expect(speakerCardQaStatus(findings)).toBe('fail');
  });

  it('flags an unpublished session as a fail', () => {
    const findings = qa({ isPublished: false });
    expect(codes(findings)).toContain('unpublished');
    expect(speakerCardQaStatus(findings)).toBe('fail');
  });

  it('flags a draft schedule as unpublished for every session card', () => {
    const findings = qa({ schedulePublished: false });
    expect(codes(findings)).toContain('unpublished');
    expect(findings.find((f) => f.code === 'unpublished')?.message).toMatch(
      /schedule/i,
    );
  });

  it('reports inconsistent name sizes across a roster', () => {
    expect(
      speakerCardSetNameSizesConsistent(['Ada Lovelace', 'Prof. Comet Ashford']),
    ).toBe(true);
    expect(
      speakerCardSetNameSizesConsistent([
        'Ada Lovelace',
        'Dr. Nebula Vex Extra Long Name',
      ]),
    ).toBe(false);
    expect(speakerCardSetNameSizesConsistent([])).toBe(true);
  });
});

describe('speaker card studio row + session filters', () => {
  it('treats BREAK / LUNCH / NETWORKING as non-cards', () => {
    expect(isSpeakerCardSessionType('TALK')).toBe(true);
    expect(isSpeakerCardSessionType('KEYNOTE')).toBe(true);
    expect(isSpeakerCardSessionType('BREAK')).toBe(false);
    expect(isSpeakerCardSessionType('LUNCH')).toBe(false);
    expect(isSpeakerCardSessionType('NETWORKING')).toBe(false);
  });

  it('treats accepted and confirmed CFP rows as needing a session', () => {
    expect(isSpeakerCardCfpStatus('ACCEPTED')).toBe(true);
    expect(isSpeakerCardCfpStatus('CONFIRMED')).toBe(true);
    expect(isSpeakerCardCfpStatus('SUBMITTED')).toBe(false);
    expect(isSpeakerCardCfpStatus('DECLINED')).toBe(false);
  });

  it('builds a live preview URL only when the public renderer can answer', () => {
    const live = buildSpeakerCardStudioRow({
      id: 'sess_ada',
      eventSlug: 'orbital',
      sessionId: 'sess_ada',
      speakerName: 'Ada Lovelace',
      speakerTitle: 'Chief Scientist',
      speakerCompany: 'Analytical Engines',
      speakerPhoto: '/avatars/space-jam/ada-lovelace.webp',
      sessionTitle: 'On Computable Numbers',
      isPublished: true,
      schedulePublished: true,
      publicOrigin: ORIGIN,
    });
    expect(live.cardImageUrl).toBe(
      '/api/og/speaker-card?eventSlug=orbital&sessionId=sess_ada',
    );
    expect(live.qaStatus).toBe('pass');
    expect(isSpeakerCardExportable(live)).toBe(true);

    const draft = buildSpeakerCardStudioRow({
      id: 'cfp:1',
      eventSlug: 'orbital',
      sessionId: null,
      speakerName: 'Titan Brooks',
      speakerTitle: 'Pilot',
      speakerCompany: 'Orbital',
      speakerPhoto: '/avatars/space-jam/titan-brooks.webp',
      sessionTitle: 'Docking in the Dark',
      isPublished: false,
      schedulePublished: true,
      publicOrigin: ORIGIN,
    });
    expect(draft.cardImageUrl).toBeNull();
    expect(codes(draft.findings)).toContain('missing_session');
    expect(isSpeakerCardExportable(draft)).toBe(false);
  });
});

describe('speaker card studio export selection', () => {
  const passing = row({ id: 'pass-1' });
  const warning = row({
    id: 'warn-1',
    qaStatus: 'warn',
    findings: [
      {
        code: 'missing_headshot',
        severity: 'warn',
        message: 'No headshot.',
      },
    ],
  });
  const failingRenderable = row({
    id: 'fail-1',
    qaStatus: 'fail',
    findings: [
      {
        code: 'missing_name',
        severity: 'fail',
        message: 'Speaker name is missing.',
      },
    ],
  });
  const unpublished = row({
    id: 'draft-1',
    sessionId: 'draft-1',
    isPublished: false,
    cardImageUrl: null,
    qaStatus: 'fail',
    findings: [
      {
        code: 'unpublished',
        severity: 'fail',
        message: 'Session is not published.',
      },
    ],
  });
  const missingSession = row({
    id: 'cfp:1',
    sessionId: null,
    cardImageUrl: null,
    qaStatus: 'fail',
    findings: [
      {
        code: 'missing_session',
        severity: 'fail',
        message: 'Not scheduled.',
      },
    ],
  });

  const all = [
    passing,
    warning,
    failingRenderable,
    unpublished,
    missingSession,
  ];

  it('defaults to passing and warning cards that the renderer can produce', () => {
    const selected = defaultExportSelection(all);
    expect([...selected].sort()).toEqual(['pass-1', 'warn-1']);
  });

  it('exports only the selected subset, preserving input order', () => {
    const chosen = selectCardsForExport(
      all,
      new Set(['warn-1', 'pass-1']),
      { includeFailing: false },
    );
    expect(chosen.map((card) => card.id)).toEqual(['pass-1', 'warn-1']);
  });

  it('excludes failing cards unless the override is on', () => {
    const without = selectCardsForExport(
      all,
      new Set(all.map((card) => card.id)),
      { includeFailing: false },
    );
    expect(without.map((card) => card.id)).toEqual(['pass-1', 'warn-1']);

    const withFailing = selectCardsForExport(
      all,
      new Set(all.map((card) => card.id)),
      { includeFailing: true },
    );
    expect(withFailing.map((card) => card.id)).toEqual([
      'pass-1',
      'warn-1',
      'fail-1',
    ]);
  });

  it('never exports unpublished or unscheduled cards, even with the override', () => {
    const chosen = selectCardsForExport(
      all,
      new Set(['draft-1', 'cfp:1', 'fail-1']),
      { includeFailing: true },
    );
    expect(chosen.map((card) => card.id)).toEqual(['fail-1']);
  });

  it('exports nothing when the selection is empty', () => {
    expect(
      selectCardsForExport(all, new Set(), { includeFailing: true }),
    ).toEqual([]);
  });

  it('ignores selected ids that are not in the card list', () => {
    expect(
      selectCardsForExport(all, new Set(['nope']), { includeFailing: true }),
    ).toEqual([]);
  });
});

describe('speaker card studio filenames and QA report', () => {
  it('names a unique speaker <event>-<speaker>.png', () => {
    const names = uniqueSpeakerCardExportFilenames('Orbital Summit', [
      { id: 'a', sessionId: 'sess_a', speakerName: 'Ada Lovelace' },
    ]);
    expect(names.get('a')).toBe('orbital-summit-ada-lovelace.png');
  });

  it('disambiguates two sessions by the same speaker', () => {
    const names = uniqueSpeakerCardExportFilenames('orbital', [
      { id: 'a', sessionId: 'sess_keynote', speakerName: 'Ada Lovelace' },
      { id: 'b', sessionId: 'sess_workshop', speakerName: 'Ada Lovelace' },
    ]);
    expect(names.get('a')).toBe('orbital-ada-lovelace-sess-keynote.png');
    expect(names.get('b')).toBe('orbital-ada-lovelace-sess-workshop.png');
    expect(names.get('a')).not.toBe(names.get('b'));
  });

  it('builds a machine-readable QA report', () => {
    const cards = [
      row({ id: 'pass-1' }),
      row({
        id: 'fail-1',
        qaStatus: 'fail',
        sessionId: null,
        cardImageUrl: null,
        findings: [
          {
            code: 'missing_session',
            severity: 'fail',
            message: 'Not scheduled.',
          },
        ],
      }),
    ];
    const report = buildSpeakerCardQaReport(
      'orbital',
      cards,
      '2026-08-17T00:00:00.000Z',
    );
    expect(report.eventSlug).toBe('orbital');
    expect(report.generatedAt).toBe('2026-08-17T00:00:00.000Z');
    expect(report.summary).toEqual({ total: 2, pass: 1, warn: 0, fail: 1 });
    expect(report.cards[0]?.exportable).toBe(true);
    expect(report.cards[1]?.exportable).toBe(false);
    expect(report.cards[1]?.findings[0]?.code).toBe('missing_session');
  });

  it('keeps a session suffix helper for per-card downloads', () => {
    expect(speakerCardExportFilename('orbital', 'Ada Lovelace', 'sess_ada')).toBe(
      'orbital-ada-lovelace-sess-ada.png',
    );
  });
});
