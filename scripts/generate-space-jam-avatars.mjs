/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Generates hand-designed "space crew" avatars for every named person in
 * the Space Jam demo seed (speakers, attendees, scholarship recipients) —
 * replacing the DiceBear "bottts" placeholder used by speakerPhotoUrl().
 *
 * Style: Futurama-flavored, three archetypes (human / alien / robot) mixed
 * across every role. v2: gradient shading instead of flat fills, a two-tier
 * stroke hierarchy (heavier silhouette / lighter interior detail), eye
 * catchlights, metallic sheen on robots, soft glow halos on lit elements —
 * the same polish pass the sponsor logos got.
 *
 * Deterministic: a person's full name hashes to an archetype, a feature
 * variant, and a color family, so re-running this script always produces
 * the same face for the same name.
 *
 * Run: node scripts/generate-space-jam-avatars.mjs "Full Name" ["Full Name 2" ...]
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "public",
  "avatars",
  "space-jam"
);

const SIZE = 200;
const C = SIZE / 2;
const OUTLINE = "#1A1A1A";
const OUTLINE_HEAVY = 3.5; // outer silhouette
const OUTLINE_LIGHT = 2; // interior detail lines

// ── deterministic hash → seeded RNG ─────────────────────────
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

let gid = 0;
function nextId(prefix) {
  return `${prefix}${gid++}`;
}

/** Radial "lit from upper-left" gradient — the shading workhorse. */
function shadeGrad(light, dark) {
  const id = nextId("s");
  return {
    id,
    defs: `<radialGradient id="${id}" cx="0.32" cy="0.28" r="0.85">
      <stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/>
    </radialGradient>`,
  };
}

/** Diagonal metallic sheen gradient for robot plating. */
function metalGrad(base, dark) {
  const id = nextId("m");
  return {
    id,
    defs: `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.55"/>
      <stop offset="0.25" stop-color="${base}"/>
      <stop offset="1" stop-color="${dark}"/>
    </linearGradient>`,
  };
}

function softBg(light) {
  const id = nextId("bg");
  return {
    id,
    defs: `<radialGradient id="${id}" cx="0.4" cy="0.32" r="0.85">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="${light}"/>
    </radialGradient>`,
  };
}

// ── palettes ─────────────────────────────────────────────
const HUMAN_SKIN = [
  ["#FBD7B3", "#E7A96E"], ["#E9BC8E", "#C4854A"], ["#C9925E", "#96602F"],
  ["#A16C42", "#6E4523"], ["#7C4E2C", "#4C2C16"],
];
const HUMAN_HAIR = ["#332619", "#6B4626", "#B96A34", "#161616", "#8A5CB8", "#C6524F"];
const ALIEN_SKIN = [
  ["#8CE0A6", "#3D9459"], ["#6BD1D1", "#278080"], ["#BB9BF0", "#6F3FCC"],
  ["#7CB2ED", "#2E63B0"], ["#EFA0D9", "#B84B93"],
];
const ROBOT_PLATE = [
  ["#B8C4D0", "#6B7B8C"], ["#D8B074", "#96692A"], ["#8FB4E0", "#3E6FA3"], ["#B0B0BE", "#5E5E6E"],
];
const BG_TINT = {
  human: ["#FBEBD6", "#F6E6EF", "#E6EFF9", "#EBF6E7"],
  alien: ["#E4F5EA", "#E1F6F6", "#EFE4F9", "#E3EDFA", "#FAE4F1"],
  robot: ["#EEF1F4", "#F5EFE4", "#E9EFF7", "#EFEFEF"],
};

function collar(colorPair) {
  const g = metalGrad(colorPair[0], colorPair[1]);
  return `<defs>${g.defs}</defs>
    <path d="M ${C - 48} ${SIZE - 6} L ${C - 31} ${C + 33} L ${C + 31} ${C + 33} L ${C + 48} ${SIZE - 6} Z" fill="url(#${g.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>
    <path d="M ${C - 10} ${C + 33} L ${C} ${C + 49} L ${C + 10} ${C + 33} Z" fill="#F8FAFC" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}" stroke-linejoin="round"/>
    <ellipse cx="${C}" cy="${SIZE - 4}" rx="30" ry="6" fill="#000000" opacity="0.12"/>`;
}

function eyePair(cx, cy, spread, size, browTilt = 1) {
  return [-1, 1]
    .map((dir) => {
      const x = cx + dir * spread;
      return `<path d="M ${x - size * 1.3} ${cy - size * 1.5} Q ${x} ${cy - size * 2.1} ${x + size * 1.3} ${cy - size * 1.5}" fill="none" stroke="${OUTLINE}" stroke-width="2.2" stroke-linecap="round" transform="rotate(${dir * browTilt * 6} ${x} ${cy})"/>
        <ellipse cx="${x}" cy="${cy}" rx="${size}" ry="${size * 1.18}" fill="#FFFFFF" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
        <circle cx="${x + dir * size * 0.18}" cy="${cy + size * 0.18}" r="${size * 0.52}" fill="#1A1A1A"/>
        <circle cx="${x + dir * size * 0.18 - size * 0.16}" cy="${cy + size * 0.18 - size * 0.22}" r="${size * 0.16}" fill="#FFFFFF"/>`;
    })
    .join("\n    ");
}

function singleEye(cx, cy, size) {
  return `<ellipse cx="${cx}" cy="${cy}" rx="${size * 1.3}" ry="${size}" fill="#FFFFFF" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
    <circle cx="${cx}" cy="${cy}" r="${size * 0.52}" fill="#1A1A1A"/>
    <circle cx="${cx - size * 0.18}" cy="${cy - size * 0.22}" r="${size * 0.17}" fill="#FFFFFF"/>`;
}

function doc(defsList, inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
  <defs>${defsList.join("")}</defs>
  ${inner}
</svg>
`;
}

// ── HUMAN ────────────────────────────────────────────────
function human(rng) {
  const [skinL, skinD] = pick(rng, HUMAN_SKIN);
  const hair = pick(rng, HUMAN_HAIR);
  const bgTint = pick(rng, BG_TINT.human);
  const hairStyle = pick(rng, ["short", "bun", "mohawk", "bald", "ponytail"]);
  const mouthStyle = pick(rng, ["smile", "grin", "flat"]);
  const headset = rng() < 0.3;

  const skinGrad = shadeGrad(skinL, skinD);
  const hairGrad = shadeGrad(hair, hair);
  const bgGrad = softBg(bgTint);
  const defs = [skinGrad.defs, hairGrad.defs, bgGrad.defs];

  const hairShape = {
    short: `<path d="M ${C - 36} ${C - 4} Q ${C - 38} ${C - 48} ${C} ${C - 48} Q ${C + 38} ${C - 48} ${C + 36} ${C - 4} L ${C + 30} ${C - 16} Q ${C + 26} ${C - 36} ${C} ${C - 36} Q ${C - 26} ${C - 36} ${C - 30} ${C - 16} Z" fill="url(#${hairGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>
      <path d="M ${C - 22} ${C - 36} Q ${C - 10} ${C - 44} ${C + 4} ${C - 40}" fill="none" stroke="#FFFFFF" stroke-width="2" opacity="0.35" stroke-linecap="round"/>`,
    bun: `<path d="M ${C - 36} ${C - 4} Q ${C - 36} ${C - 42} ${C} ${C - 42} Q ${C + 36} ${C - 42} ${C + 36} ${C - 4} L ${C + 29} ${C - 13} Q ${C + 24} ${C - 30} ${C} ${C - 30} Q ${C - 24} ${C - 30} ${C - 29} ${C - 13} Z" fill="url(#${hairGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>
      <circle cx="${C}" cy="${C - 46}" r="13" fill="url(#${hairGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
      <path d="M ${C - 6} ${C - 50} Q ${C} ${C - 54} ${C + 6} ${C - 50}" fill="none" stroke="#FFFFFF" stroke-width="1.6" opacity="0.4" stroke-linecap="round"/>`,
    mohawk: `<path d="M ${C - 9} ${C - 46} Q ${C} ${C - 52} ${C + 9} ${C - 46} L ${C + 5} ${C - 8} L ${C - 5} ${C - 8} Z" fill="url(#${hairGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>`,
    bald: `<path d="M ${C - 34} ${C - 8} Q ${C - 34} ${C - 30} ${C} ${C - 30} Q ${C + 34} ${C - 30} ${C + 34} ${C - 8}" fill="none" stroke="${OUTLINE}" stroke-width="1.5" opacity="0.25"/>`,
    ponytail: `<path d="M ${C - 34} ${C - 4} Q ${C - 34} ${C - 40} ${C} ${C - 40} Q ${C + 34} ${C - 40} ${C + 34} ${C - 4} L ${C + 28} ${C - 12} Q ${C + 22} ${C - 28} ${C} ${C - 28} Q ${C - 22} ${C - 28} ${C - 28} ${C - 12} Z" fill="url(#${hairGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>
      <path d="M ${C + 27} ${C - 15} Q ${C + 46} ${C - 4} ${C + 36} ${C + 18}" fill="none" stroke="url(#${hairGrad.id})" stroke-width="10" stroke-linecap="round"/>
      <path d="M ${C + 27} ${C - 15} Q ${C + 46} ${C - 4} ${C + 36} ${C + 18}" fill="none" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linecap="round"/>`,
  }[hairStyle];

  const mouth = {
    smile: `<path d="M ${C - 13} ${C + 17} Q ${C} ${C + 26} ${C + 13} ${C + 17}" fill="none" stroke="${OUTLINE}" stroke-width="2.6" stroke-linecap="round"/>`,
    grin: `<path d="M ${C - 14} ${C + 15} Q ${C} ${C + 28} ${C + 14} ${C + 15} Q ${C} ${C + 22} ${C - 14} ${C + 15} Z" fill="#B23A3A" stroke="${OUTLINE}" stroke-width="2.2"/>
      <path d="M ${C - 10} ${C + 17} L ${C + 10} ${C + 17}" stroke="#FFFFFF" stroke-width="2" opacity="0.7"/>`,
    flat: `<line x1="${C - 11}" y1="${C + 18}" x2="${C + 11}" y2="${C + 18}" stroke="${OUTLINE}" stroke-width="2.6" stroke-linecap="round"/>`,
  }[mouthStyle];

  return doc(defs, `
    <circle cx="${C}" cy="${C}" r="${C}" fill="url(#${bgGrad.id})"/>
    ${collar(["#4A94EE", "#1F5CB0"])}
    <path d="M ${C - 40} ${C - 2} Q ${C - 42} ${C + 44} ${C} ${C + 44} Q ${C + 42} ${C + 44} ${C + 40} ${C - 2} Q ${C + 40} ${C - 44} ${C} ${C - 46} Q ${C - 40} ${C - 44} ${C - 40} ${C - 2} Z" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}"/>
    <ellipse cx="${C - 24}" cy="${C}" rx="6" ry="9" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
    <ellipse cx="${C + 24}" cy="${C}" rx="6" ry="9" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
    <ellipse cx="${C - 20}" cy="${C + 12}" rx="7" ry="4.5" fill="#E8746B" opacity="0.28"/>
    <ellipse cx="${C + 20}" cy="${C + 12}" rx="7" ry="4.5" fill="#E8746B" opacity="0.28"/>
    ${eyePair(C, C - 4, 15, 8.5)}
    ${mouth}
    ${hairShape}
    ${headset ? `<path d="M ${C - 42} ${C - 6} Q ${C - 54} ${C - 24} ${C - 32} ${C - 36}" fill="none" stroke="#27272A" stroke-width="4" stroke-linecap="round"/>
      <circle cx="${C - 42}" cy="${C - 4}" r="6.5" fill="#27272A" stroke="${OUTLINE}" stroke-width="1.8"/>
      <circle cx="${C - 43}" cy="${C - 6}" r="2" fill="#F97316"/>` : ""}
  `);
}

// ── ALIEN ────────────────────────────────────────────────
function alien(rng) {
  const [skinL, skinD] = pick(rng, ALIEN_SKIN);
  const bgTint = pick(rng, BG_TINT.alien);
  const headShape = pick(rng, ["elongated", "bulbous", "angular"]);
  const eyeVariant = pick(rng, ["single", "pair", "triple"]);
  const hasAntennae = rng() < 0.6;

  const skinGrad = shadeGrad(skinL, skinD);
  const bgGrad = softBg(bgTint);
  const defs = [skinGrad.defs, bgGrad.defs];

  const head = {
    elongated: `<path d="M ${C - 30} ${C + 20} Q ${C - 34} ${C - 20} ${C - 16} ${C - 48} Q ${C} ${C - 62} ${C + 16} ${C - 48} Q ${C + 34} ${C - 20} ${C + 30} ${C + 20} Q ${C + 16} ${C + 34} ${C} ${C + 34} Q ${C - 16} ${C + 34} ${C - 30} ${C + 20} Z" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}"/>`,
    bulbous: `<path d="M ${C - 42} ${C + 6} Q ${C - 46} ${C - 44} ${C} ${C - 46} Q ${C + 46} ${C - 44} ${C + 42} ${C + 6} Q ${C + 30} ${C + 26} ${C} ${C + 26} Q ${C - 30} ${C + 26} ${C - 42} ${C + 6} Z" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}"/>`,
    angular: `<path d="M ${C} ${C - 48} L ${C + 34} ${C - 8} Q ${C + 36} ${C + 4} ${C + 22} ${C + 28} L ${C - 22} ${C + 28} Q ${C - 36} ${C + 4} ${C - 34} ${C - 8} Z" fill="url(#${skinGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>`,
  }[headShape];

  const texture = [...Array(4)]
    .map(() => {
      const x = C + (rng() - 0.5) * 44;
      const y = C - 10 + (rng() - 0.5) * 40;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(1.5 + rng() * 1.5).toFixed(1)}" fill="${skinD}" opacity="0.3"/>`;
    })
    .join("");

  const eyes =
    eyeVariant === "single"
      ? singleEye(C, C - 8, 15)
      : eyeVariant === "triple"
        ? [-18, 0, 18]
            .map(
              (dx) =>
                `<circle cx="${C + dx}" cy="${C - 8}" r="7.5" fill="#FFFFFF" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/><circle cx="${C + dx}" cy="${C - 8}" r="3.8" fill="#1A1A1A"/><circle cx="${C + dx - 1.4}" cy="${C - 10}" r="1.3" fill="#FFFFFF"/>`
            )
            .join("\n    ")
        : eyePair(C, C - 8, 16, 10, 0);

  const antennae = hasAntennae
    ? [-14, 14]
        .map((dx) => {
          const gid = nextId("ag");
          return `<defs><radialGradient id="${gid}" cx="0.4" cy="0.3" r="0.7"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="${skinD}"/></radialGradient></defs>
            <path d="M ${C + dx * 0.5} ${C - 42} Q ${C + dx * 0.9} ${C - 56} ${C + dx} ${C - 64}" fill="none" stroke="${OUTLINE}" stroke-width="2.4" stroke-linecap="round"/>
            <circle cx="${C + dx}" cy="${C - 66}" r="5.5" fill="url(#${gid})" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>`;
        })
        .join("\n    ")
    : "";

  return doc(defs, `
    <circle cx="${C}" cy="${C}" r="${C}" fill="url(#${bgGrad.id})"/>
    ${collar(["#9D6FF0", "#5B2FB0"])}
    ${head}
    ${texture}
    ${eyes}
    <path d="M ${C - 9} ${C + 15} Q ${C} ${C + 21} ${C + 9} ${C + 15}" fill="none" stroke="${OUTLINE}" stroke-width="2.4" stroke-linecap="round"/>
    ${antennae}
  `);
}

// ── ROBOT ────────────────────────────────────────────────
function robot(rng) {
  const [plateL, plateD] = pick(rng, ROBOT_PLATE);
  const bgTint = pick(rng, BG_TINT.robot);
  const headShape = pick(rng, ["square", "hex", "dome"]);
  const eyeVariant = pick(rng, ["visor", "leds"]);
  const hasAntenna = rng() < 0.5;

  const plateGrad = metalGrad(plateL, plateD);
  const bgGrad = softBg(bgTint);
  const defs = [plateGrad.defs, bgGrad.defs];

  const head = {
    square: `<rect x="${C - 38}" y="${C - 46}" width="76" height="72" rx="12" fill="url(#${plateGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}"/>`,
    hex: `<polygon points="${C - 20},${C - 46} ${C + 20},${C - 46} ${C + 40},${C - 8} ${C + 20},${C + 28} ${C - 20},${C + 28} ${C - 40},${C - 8}" fill="url(#${plateGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}" stroke-linejoin="round"/>`,
    dome: `<path d="M ${C - 36} ${C + 22} L ${C - 36} ${C - 10} Q ${C - 36} ${C - 48} ${C} ${C - 48} Q ${C + 36} ${C - 48} ${C + 36} ${C - 10} L ${C + 36} ${C + 22} Z" fill="url(#${plateGrad.id})" stroke="${OUTLINE}" stroke-width="${OUTLINE_HEAVY}"/>`,
  }[headShape];

  const rivets = [
    [C - 30, C - 38], [C + 30, C - 38], [C - 30, C + 18], [C + 30, C + 18],
  ]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.4" fill="${plateD}" stroke="${OUTLINE}" stroke-width="1.2"/>`)
    .join("");

  const eyeGlowId = nextId("eg");
  const eyeGlowDefs = `<radialGradient id="${eyeGlowId}" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#38BDF8" stop-opacity="0.55"/><stop offset="1" stop-color="#38BDF8" stop-opacity="0"/></radialGradient>`;
  defs.push(eyeGlowDefs);

  const eyes =
    eyeVariant === "visor"
      ? `<ellipse cx="${C}" cy="${C - 2}" rx="34" ry="16" fill="url(#${eyeGlowId})"/>
         <rect x="${C - 27}" y="${C - 9}" width="54" height="14" rx="7" fill="#0EA5E9" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
         <rect x="${C - 22}" y="${C - 6}" width="12" height="7" rx="2" fill="#E0F6FF" opacity="0.85"/>`
      : [-16, 16]
          .map(
            (dx) =>
              `<circle cx="${C + dx}" cy="${C - 4}" r="13" fill="url(#${eyeGlowId})"/>
               <circle cx="${C + dx}" cy="${C - 4}" r="9.5" fill="#0EA5E9" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>
               <circle cx="${C + dx - 3}" cy="${C - 7}" r="2.6" fill="#E0F6FF"/>`
          )
          .join("\n    ");

  const panelLines = [-22, 0, 22]
    .map((dx) => `<line x1="${C + dx}" y1="${C + 15}" x2="${C + dx}" y2="${C + 24}" stroke="${OUTLINE}" stroke-width="1.6" opacity="0.5"/>`)
    .join("\n    ");

  const antennaGlowId = nextId("antg");
  defs.push(`<radialGradient id="${antennaGlowId}" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#FB923C" stop-opacity="0.6"/><stop offset="1" stop-color="#FB923C" stop-opacity="0"/></radialGradient>`);

  return doc(defs, `
    <circle cx="${C}" cy="${C}" r="${C}" fill="url(#${bgGrad.id})"/>
    ${collar(["#94A3B4", "#4C5866"])}
    ${head}
    ${rivets}
    ${eyes}
    <rect x="${C - 15}" y="${C + 15}" width="30" height="6" rx="2" fill="#27272A" stroke="${OUTLINE}" stroke-width="1.6"/>
    ${panelLines}
    ${hasAntenna ? `<line x1="${C}" y1="${C - 46}" x2="${C}" y2="${C - 64}" stroke="${OUTLINE}" stroke-width="2.4"/>
      <circle cx="${C}" cy="${C - 66}" r="10" fill="url(#${antennaGlowId})"/>
      <circle cx="${C}" cy="${C - 66}" r="5.5" fill="#F97316" stroke="${OUTLINE}" stroke-width="${OUTLINE_LIGHT}"/>` : ""}
  `);
}

// ── entry point ──────────────────────────────────────────

export function avatarSlugForName(fullName) {
  return fullName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildAvatar(fullName) {
  const rng = mulberry32(hashString(fullName));
  const archetype = pick(rng, ["human", "alien", "robot"]);
  const builder = { human, alien, robot }[archetype];
  return builder(rng);
}

const NAMES = process.argv.slice(2);
if (NAMES.length === 0) {
  console.error('Usage: node generate-space-jam-avatars.mjs "Full Name" ["Full Name 2" ...]');
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const name of NAMES) {
  const svg = buildAvatar(name);
  const slug = avatarSlugForName(name);
  writeFileSync(join(OUT_DIR, `${slug}.svg`), svg, "utf8");
}
console.log(`Wrote ${NAMES.length} avatars to ${OUT_DIR}`);
