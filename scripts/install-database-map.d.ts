/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export const INSTALL_DATABASE_MAP_JSON_ENV: string;
export const INSTALL_DATABASE_MAP_PATH_ENV: string;
export const EXAMPLE_INSTALL_MAP_REFUSAL: string;
export const EXAMPLE_INSTALL_DATABASE_MAP_PATH: string;
export const LOCAL_INSTALL_DATABASE_MAP_PATH: string;

export function isTruthyEnv(value: unknown): boolean;

export function isDeploymentGuardContext(
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
): boolean;

export function isExampleInstallDatabaseMap(
  map: unknown,
  source?: string,
): boolean;

export type LoadedInstallDatabaseMap =
  | {
      ok: true;
      map: Record<string, unknown>;
      example: boolean;
      source: string;
    }
  | {
      ok: false;
      map: null;
      example: false;
      source: string;
      error: string;
    };

export function loadInstallDatabaseMap(options?: {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  fresh?: boolean;
}): LoadedInstallDatabaseMap;

export function warnIfExampleInstallMap(
  loaded: { example?: boolean; ok?: boolean },
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
): void;
