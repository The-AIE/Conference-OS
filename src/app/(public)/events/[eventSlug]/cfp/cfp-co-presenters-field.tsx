'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  useFieldArray,
  type Control,
  type FieldErrors,
  type UseFormRegister,
} from 'react-hook-form';
import {
  CFP_MAX_CO_PRESENTERS,
  type CfpSubmissionFormInput,
} from '@/lib/cfp-validation';

const INPUT_CLASS =
  'w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500';
const LABEL_CLASS = 'block text-sm font-medium text-gray-700 mb-1';

type CoPresenterKey = 'name' | 'jobTitle' | 'organization' | 'linkedinUrl';

const FIELDS: ReadonlyArray<{
  key: CoPresenterKey;
  label: string;
  type: 'text' | 'url';
  placeholder?: string;
  wide?: boolean;
}> = [
  { key: 'name', label: 'Full name *', type: 'text', wide: true },
  { key: 'jobTitle', label: 'Job title', type: 'text' },
  { key: 'organization', label: 'Organization', type: 'text' },
  {
    key: 'linkedinUrl',
    label: 'LinkedIn URL',
    type: 'url',
    placeholder: 'https://www.linkedin.com/in/...',
    wide: true,
  },
];

/**
 * #723: optional, repeatable co-presenter rows on the CFP talk step. Values
 * live in the parent form state, so they survive moving between steps.
 */
export function CfpCoPresentersField({
  control,
  register,
  errors,
}: {
  control: Control<CfpSubmissionFormInput>;
  register: UseFormRegister<CfpSubmissionFormInput>;
  errors: FieldErrors<CfpSubmissionFormInput>;
}) {
  const { fields, append, remove } = useFieldArray({ control, name: 'coPresenters' });
  const listError = errors.coPresenters?.root?.message ?? errors.coPresenters?.message;

  return (
    <fieldset
      className="rounded-lg border border-gray-200 bg-gray-50/80 p-4"
      data-testid="cfp-co-presenters"
    >
      <legend className="px-1 text-sm font-semibold text-gray-900">
        Co-presenters (optional)
      </legend>
      <p className="mb-3 text-sm text-gray-600">
        Presenting with someone? List each co-presenter so everyone is considered
        a presenter on this proposal. Check with them before you add their
        details. You can list up to {CFP_MAX_CO_PRESENTERS}.
      </p>
      <div className="space-y-4">
        {fields.map((field, index) => (
          <div
            key={field.id}
            className="rounded-lg border border-gray-200 bg-white p-4"
            data-testid={`cfp-co-presenter-${index}`}
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm font-medium text-gray-900">Co-presenter {index + 1}</p>
              <button
                type="button"
                onClick={() => remove(index)}
                className="text-sm font-medium text-red-600 hover:text-red-700"
                aria-label={`Remove co-presenter ${index + 1}`}
              >
                Remove
              </button>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {FIELDS.map(({ key, label, type, placeholder, wide }) => {
                const id = `cfp-co-presenter-${index}-${key}`;
                const message = errors.coPresenters?.[index]?.[key]?.message;
                const errorId = `${id}-error`;
                return (
                  <div key={key} className={wide ? 'sm:col-span-2' : undefined}>
                    <label htmlFor={id} className={LABEL_CLASS}>
                      {label}
                    </label>
                    <input
                      {...register(`coPresenters.${index}.${key}`)}
                      id={id}
                      type={type}
                      autoComplete="off"
                      placeholder={placeholder}
                      aria-required={key === 'name' ? true : undefined}
                      aria-invalid={message ? true : undefined}
                      aria-describedby={message ? errorId : undefined}
                      className={INPUT_CLASS}
                    />
                    {message && (
                      <p id={errorId} className="text-sm text-red-600 mt-1" role="alert">
                        {String(message)}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {listError && (
        <p className="text-sm text-red-600 mt-2" role="alert">
          {String(listError)}
        </p>
      )}
      {fields.length < CFP_MAX_CO_PRESENTERS && (
        <button
          type="button"
          onClick={() => append({ name: '' })}
          className="mt-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          {fields.length === 0 ? 'Add a co-presenter' : 'Add another co-presenter'}
        </button>
      )}
    </fieldset>
  );
}
