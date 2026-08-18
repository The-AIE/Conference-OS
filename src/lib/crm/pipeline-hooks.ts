/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CRM kernel P1 — host-registered pipeline stage hooks.
 *
 * The kernel invokes enter/exit handlers by stage *key* and does not know
 * what "committed" or "paid" means. ConferenceOS registers the existing
 * EventSponsor.paid toggle here so write-side behaviour stays identical
 * to the previous inline `pipelineStageWriteSideEffects`.
 */

export type PipelineStageHookDirection = "enter" | "exit";

export type PipelineStageHookContext = {
  stageKey: string;
  direction: PipelineStageHookDirection;
  fromKey?: string | null;
  toKey?: string | null;
};

export type PipelineStageHookResult = {
  paid?: boolean;
};

export type PipelineStageHook = (
  ctx: PipelineStageHookContext,
) => PipelineStageHookResult | void;

const enterHandlers = new Map<string, PipelineStageHook[]>();
const exitHandlers = new Map<string, PipelineStageHook[]>();

function addHandler(
  bag: Map<string, PipelineStageHook[]>,
  stageKey: string,
  handler: PipelineStageHook,
): void {
  const list = bag.get(stageKey) ?? [];
  list.push(handler);
  bag.set(stageKey, list);
}

export function registerOnStageEnter(
  stageKey: string,
  handler: PipelineStageHook,
): void {
  addHandler(enterHandlers, stageKey, handler);
}

export function registerOnStageExit(
  stageKey: string,
  handler: PipelineStageHook,
): void {
  addHandler(exitHandlers, stageKey, handler);
}

function applyHandlers(
  bag: Map<string, PipelineStageHook[]>,
  ctx: PipelineStageHookContext,
  acc: PipelineStageHookResult,
): PipelineStageHookResult {
  for (const handler of bag.get(ctx.stageKey) ?? []) {
    const result = handler(ctx);
    if (result && typeof result.paid === "boolean") {
      acc.paid = result.paid;
    }
  }
  return acc;
}

/**
 * Fire exit hooks for `fromKey` (when it differs from `toKey`), then enter
 * hooks for `toKey`. Default `paid` is false so a destination other than
 * "paid" still clears the flag — matching the pre-extraction
 * `pipelineStageWriteSideEffects` (destination-only).
 */
export function invokePipelineStageTransition(input: {
  fromKey: string | null;
  toKey: string;
}): PipelineStageHookResult {
  const acc: PipelineStageHookResult = { paid: false };
  if (input.fromKey && input.fromKey !== input.toKey) {
    applyHandlers(
      exitHandlers,
      {
        stageKey: input.fromKey,
        direction: "exit",
        fromKey: input.fromKey,
        toKey: input.toKey,
      },
      acc,
    );
  }
  applyHandlers(
    enterHandlers,
    {
      stageKey: input.toKey,
      direction: "enter",
      fromKey: input.fromKey,
      toKey: input.toKey,
    },
    acc,
  );
  return acc;
}

function registerConferenceOsPipelineHooks(): void {
  registerOnStageEnter("paid", () => ({ paid: true }));
  registerOnStageExit("paid", () => ({ paid: false }));
}

registerConferenceOsPipelineHooks();

/** Test helper: drop extra handlers and restore the COS host defaults. */
export function resetPipelineHooksForTests(): void {
  enterHandlers.clear();
  exitHandlers.clear();
  registerConferenceOsPipelineHooks();
}
