/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { pipelineStageWriteSideEffects } from '../../src/lib/crm/local-core';
import {
  invokePipelineStageTransition,
  registerOnStageEnter,
  registerOnStageExit,
  resetPipelineHooksForTests,
} from '../../src/lib/crm/pipeline-hooks';
import {
  subjectKindWriteFields,
  toPipelineStageKey,
} from '../../src/lib/crm/registry';

afterEach(() => {
  resetPipelineHooksForTests();
});

describe('CRM pipeline hooks (kernel P1)', () => {
  it('fires onStageEnter / onStageExit with the destination and origin keys', () => {
    const seen: Array<{ dir: string; key: string; from: string | null | undefined; to: string | null | undefined }> =
      [];
    registerOnStageEnter('committed', (ctx) => {
      seen.push({
        dir: ctx.direction,
        key: ctx.stageKey,
        from: ctx.fromKey,
        to: ctx.toKey,
      });
    });
    registerOnStageExit('prospect', (ctx) => {
      seen.push({
        dir: ctx.direction,
        key: ctx.stageKey,
        from: ctx.fromKey,
        to: ctx.toKey,
      });
    });

    invokePipelineStageTransition({ fromKey: 'prospect', toKey: 'committed' });

    expect(seen).toEqual([
      { dir: 'exit', key: 'prospect', from: 'prospect', to: 'committed' },
      { dir: 'enter', key: 'committed', from: 'prospect', to: 'committed' },
    ]);
  });

  it('does not fire exit hooks when fromKey is null or matches toKey', () => {
    const exits: string[] = [];
    registerOnStageExit('paid', () => {
      exits.push('paid');
    });
    invokePipelineStageTransition({ fromKey: null, toKey: 'paid' });
    invokePipelineStageTransition({ fromKey: 'paid', toKey: 'paid' });
    expect(exits).toEqual([]);
  });

  it('extracted paid toggle matches the pre-hook inline behaviour', () => {
    // Historical inline code: paid = (stage === "PAID").
    expect(pipelineStageWriteSideEffects('PAID')).toEqual({
      pipelineStage: 'PAID',
      paid: true,
    });
    expect(pipelineStageWriteSideEffects('COMMITTED')).toEqual({
      pipelineStage: 'COMMITTED',
      paid: false,
    });
    expect(pipelineStageWriteSideEffects('PROSPECT')).toEqual({
      pipelineStage: 'PROSPECT',
      paid: false,
    });
    expect(pipelineStageWriteSideEffects('LOST')).toEqual({
      pipelineStage: 'LOST',
      paid: false,
    });

    const viaHookToPaid = invokePipelineStageTransition({
      fromKey: toPipelineStageKey('COMMITTED'),
      toKey: toPipelineStageKey('PAID'),
    });
    expect(viaHookToPaid.paid).toBe(true);

    const viaHookLeavingPaid = invokePipelineStageTransition({
      fromKey: toPipelineStageKey('PAID'),
      toKey: toPipelineStageKey('COMMITTED'),
    });
    expect(viaHookLeavingPaid.paid).toBe(false);
  });

  it('host enter/exit handlers keyed by stage key can contribute effects', () => {
    registerOnStageEnter('qualified', () => ({ paid: false }));
    const result = invokePipelineStageTransition({
      fromKey: 'lead',
      toKey: 'qualified',
    });
    expect(result.paid).toBe(false);
  });
});

describe('CRM kernel P1 dual-write helper (pipeline + subject)', () => {
  it('subjectKindWriteFields keeps enum and string columns in agreement', () => {
    const payload = subjectKindWriteFields('EVENT_SPONSOR');
    expect(payload.subjectKind).toBe('EVENT_SPONSOR');
    expect(payload.subjectKindKey).toBe('event_sponsor');
  });
});
