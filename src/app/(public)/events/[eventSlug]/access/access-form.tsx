'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { verifyEventAccessPasswordAction } from './actions';

interface EventAccessFormProps {
  eventSlug: string;
  nextPath: string;
}

export function EventAccessForm({ eventSlug, nextPath }: EventAccessFormProps) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await verifyEventAccessPasswordAction({
        eventSlug,
        password,
        nextPath,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // Full navigation so layout re-reads the unlock cookie.
      router.replace(result.redirectTo);
      router.refresh();
    });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="event-access-password"
          className="mb-2 block text-sm font-medium text-gray-300"
        >
          Access password
        </label>
        <input
          id="event-access-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={pending}
          className="w-full rounded-md border border-white/10 bg-space-900 px-3 py-2 text-white placeholder:text-gray-500 focus:border-nebula-400 focus:outline-none focus:ring-1 focus:ring-nebula-400 disabled:opacity-50"
          placeholder="Enter password"
        />
      </div>
      {error && (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending || !password}
        className="w-full rounded-md bg-nebula-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-nebula-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? 'Checking…' : 'Continue'}
      </button>
    </form>
  );
}
