/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** #723: a co-presenter the submitter named on the proposal. */
export interface CfpCoPresenterRow {
  name: string;
  jobTitle?: string;
  organization?: string;
  linkedinUrl?: string;
}

/** Organizer-only list of a proposal's co-presenters; renders nothing for a solo proposal. */
export function CfpCoPresentersDetail({
  submissionId,
  coPresenters,
}: {
  submissionId: string;
  coPresenters?: CfpCoPresenterRow[];
}) {
  if (!coPresenters || coPresenters.length === 0) return null;
  return (
    <div data-testid={`cfp-co-presenters-${submissionId}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        Co-presenters
      </p>
      <ul className="mt-1 space-y-2">
        {coPresenters.map((person, index) => (
          <li
            key={`${index}-${person.name}`}
            className="rounded-md border border-gray-600 bg-gray-900/40 px-3 py-2 text-white break-words"
          >
            <p className="font-medium">{person.name}</p>
            <p className="text-sm text-gray-300">
              {[person.jobTitle, person.organization].filter(Boolean).join(', ') || '—'}
            </p>
            {person.linkedinUrl && (
              <a
                href={person.linkedinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-blue-400 underline break-all"
              >
                {person.linkedinUrl}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
