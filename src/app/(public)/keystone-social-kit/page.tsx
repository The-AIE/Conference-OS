/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Keystone social kit',
  robots: { index: false, follow: false, nocache: true },
};

interface KitImage {
  label: string;
  size: string;
  file: string;
}

interface KitSet {
  title: string;
  blurb: string;
  eventHref?: string;
  images: KitImage[];
}

const LUNCH_DIR = '/events/keystone-ai-kickoff-lunch-and-learn/social';
const SUMMIT_DIR = '/events/keystone-ai-leadership-summit-2027/social';

const SETS: KitSet[] = [
  {
    title: 'Keystone AI Kickoff Lunch & Learn',
    blurb: 'Free lunch and learn, November 18, 2026, 11 AM to 1 PM ET. Harrisburg and online.',
    eventHref: '/events/keystone-ai-kickoff-lunch-and-learn',
    images: [
      { label: 'Landscape (LinkedIn, X, Facebook link)', size: '1200 x 630', file: `${LUNCH_DIR}/lunch-learn-landscape-1200x630.jpg` },
      { label: 'Square (Instagram, LinkedIn feed)', size: '1080 x 1080', file: `${LUNCH_DIR}/lunch-learn-square-1080x1080.jpg` },
      { label: 'Portrait (Instagram, Facebook feed)', size: '1080 x 1350', file: `${LUNCH_DIR}/lunch-learn-portrait-1080x1350.jpg` },
      { label: 'Story (Instagram, Facebook, LinkedIn)', size: '1080 x 1920', file: `${LUNCH_DIR}/lunch-learn-story-1080x1920.jpg` },
    ],
  },
  {
    title: 'Keystone AI Leadership Summit 2027',
    blurb: 'The Keystone AI Leadership Summit, April 14, 2027.',
    images: [
      { label: 'Landscape (LinkedIn, X, Facebook link)', size: '1200 x 630', file: `${SUMMIT_DIR}/summit-landscape-1200x630.jpg` },
      { label: 'Square (Instagram, LinkedIn feed)', size: '1080 x 1080', file: `${SUMMIT_DIR}/summit-square-1080x1080.jpg` },
      { label: 'Portrait (Instagram, Facebook feed)', size: '1080 x 1350', file: `${SUMMIT_DIR}/summit-portrait-1080x1350.jpg` },
      { label: 'Story (Instagram, Facebook, LinkedIn)', size: '1080 x 1920', file: `${SUMMIT_DIR}/summit-story-1080x1920.jpg` },
    ],
  },
];

export default function KeystoneSocialKitPage() {
  return (
    <div className="bg-[#0b1020] text-white">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <h1 className="text-3xl font-semibold text-white">Keystone social kit</h1>
        <p className="mt-2 max-w-2xl text-sm text-white/70">
          Share-ready images for the Keystone events. Right-click or long-press to save, or use the
          download links. This page is unlisted and not indexed by search engines.
        </p>
        {SETS.map((set) => (
          <section key={set.title} className="mt-12">
            <h2 className="text-xl font-semibold text-white">{set.title}</h2>
            <p className="mt-1 text-sm text-white/70">{set.blurb}</p>
            {set.eventHref ? (
              <p className="mt-1 text-sm">
                <a className="underline text-white" href={set.eventHref}>
                  Event page
                </a>
              </p>
            ) : null}
            <ul className="mt-6 grid gap-6 sm:grid-cols-2">
              {set.images.map((img) => (
                <li key={img.file} className="rounded-lg border border-white/10 bg-white/5 p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.file}
                    alt={`${set.title}, ${img.label}`}
                    loading="lazy"
                    className="w-full rounded"
                  />
                  <div className="mt-3 flex items-center justify-between gap-3 text-sm">
                    <span className="text-white">
                      {img.label}
                      <span className="block text-white/60">{img.size}</span>
                    </span>
                    <a
                      className="shrink-0 rounded border border-white/30 px-3 py-1.5 text-white hover:bg-white/10"
                      href={img.file}
                      download
                    >
                      Download
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
