'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useCallback, useEffect, useId, useRef, useState, type Ref } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { MIN_SEARCH_QUERY_LENGTH } from '@/lib/search';

/** False when the element or any ancestor is display: none (e.g. `hidden sm:inline-flex` on a phone). */
export function isRendered(element: HTMLElement | null): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (window.getComputedStyle(node).display === 'none') return false;
  }
  return element !== null;
}

export type SearchFormVariant = 'public' | 'public-dark' | 'organizer';

interface SearchFormProps {
  /** Base path for results, e.g. `/search` or `/organizer/events/foo/search`. */
  action: string;
  defaultQuery?: string;
  placeholder?: string;
  variant?: SearchFormVariant;
  /** Compact icon-friendly layout for nav bars. */
  compact?: boolean;
  /** Enable ⌘/Ctrl+K focus shortcut. */
  enableShortcut?: boolean;
  className?: string;
  id?: string;
  /** Escape hatches for composed controls such as SearchToggle. */
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}

const VARIANT_STYLES: Record<
  SearchFormVariant,
  { form: string; input: string; icon: string; button: string }
> = {
  public: {
    form: 'flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 shadow-sm focus-within:ring-2 focus-within:ring-blue-500/40',
    input: 'min-w-0 flex-1 border-0 bg-transparent py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400',
    icon: 'h-4 w-4 shrink-0 text-gray-400',
    // display:none — not a 1×1 hit target; Enter still submits single-field forms
    button: 'hidden',
  },
  'public-dark': {
    form: 'flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 backdrop-blur focus-within:ring-2 focus-within:ring-nebula-400/50',
    input: 'min-w-0 flex-1 border-0 bg-transparent py-2 text-sm text-white outline-none placeholder:text-white/50',
    icon: 'h-4 w-4 shrink-0 text-white/50',
    button: 'hidden',
  },
  organizer: {
    form: 'flex items-center gap-2 rounded-md border border-gray-600 bg-gray-900 px-2.5 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500',
    input: 'min-w-0 flex-1 border-0 bg-transparent py-1.5 text-sm text-gray-100 outline-none placeholder:text-gray-500',
    icon: 'h-4 w-4 shrink-0 text-gray-500',
    button: 'hidden',
  },
};

/**
 * Accessible search entry with debounced client-side navigation.
 * Submits to a server results page (`action?q=`). Debounce only applies
 * when the user is typing (live refine); Enter always navigates immediately.
 */
export function SearchForm({
  action,
  defaultQuery = '',
  placeholder = 'Search…',
  variant = 'public',
  compact = false,
  enableShortcut = false,
  className = '',
  id,
  inputRef,
  autoFocus = false,
}: SearchFormProps) {
  const router = useRouter();
  const internalInputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactId = useId();
  const inputId = id ?? `site-search-${reactId}`;
  const [value, setValue] = useState(defaultQuery);
  const styles = VARIANT_STYLES[variant];

  const navigate = useCallback(
    (q: string) => {
      const trimmed = q.trim();
      if (trimmed.length < MIN_SEARCH_QUERY_LENGTH) return;
      const url = `${action}?q=${encodeURIComponent(trimmed)}`;
      router.push(url);
    },
    [action, router]
  );

  useEffect(() => {
    setValue(defaultQuery);
  }, [defaultQuery]);

  useEffect(() => {
    if (!enableShortcut) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        // A breakpoint-hidden form (display: none) leaves the shortcut to
        // whichever search control is visible at this width.
        if (!isRendered(internalInputRef.current)) return;
        event.preventDefault();
        internalInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enableShortcut]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const onChange = (next: string) => {
    setValue(next);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    // Debounce live navigation only when refining an existing search page.
    if (typeof window !== 'undefined' && window.location.pathname === action) {
      debounceRef.current = setTimeout(() => {
        navigate(next);
      }, 300);
    }
  };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    navigate(value);
  };

  return (
    <form
      role="search"
      action={action}
      method="get"
      onSubmit={onSubmit}
      className={`${styles.form} ${compact ? 'max-w-[12rem] sm:max-w-[16rem]' : 'w-full max-w-md'} ${className}`}
      aria-label="Site search"
    >
      <Search className={styles.icon} aria-hidden={true} />
      <label htmlFor={inputId} className="sr-only">
        Search
      </label>
      <input
        ref={inputRef ?? internalInputRef}
        id={inputId}
        name="q"
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          enableShortcut ? `${placeholder} (⌘K)` : placeholder
        }
        autoComplete="off"
        enterKeyHint="search"
        className={styles.input}
        autoFocus={autoFocus}
      />
      <button type="submit" className={styles.button}>
        Search
      </button>
    </form>
  );
}
