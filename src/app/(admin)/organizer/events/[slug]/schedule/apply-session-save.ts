/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import type { updateSession } from './actions';
import type { ScheduleSession } from './schedule-types';

export function applySessionSave(
  result: Awaited<ReturnType<typeof updateSession>>,
  setSessions: Dispatch<SetStateAction<ScheduleSession[]>>,
  closeEditor: () => void,
) {
  if (!result.success) {
    toast.error(result.error);
    return;
  }
  const { success: _success, ...updated } = result;
  setSessions((current) => current.map((session) => session.id === updated.id ? { ...session, ...updated } : session));
  closeEditor();
  toast.success('Session updated successfully');
}
