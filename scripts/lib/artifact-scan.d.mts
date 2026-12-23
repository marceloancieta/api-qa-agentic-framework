// Types for scripts/lib/artifact-scan.mjs.

import type { AuthConfig } from '../../helpers/config';

export interface Needle {
  text: string;
  label: string;
}

export interface Credentials {
  variables: { name: string; where: string }[];
  pairs: { username: string; password: string; where: string }[];
}

export interface Finding {
  rule: string;
  file: string;
  line: number;
  message: string;
}

export interface Search {
  needles: Needle[];
  ignored?: Set<string>;
}

export const DEFAULT_DIRS: string[];
export const MIN_VALUE_LENGTH: number;
export const IGNORE_FILE: string;

export function secretVariablesOf(auth: AuthConfig): string[];
export function credentialVariables(environment: {
  packs: Record<string, { auth: AuthConfig; actors?: Record<string, AuthConfig> }>;
}): Credentials;
export function needlesFor(
  credentials: Credentials,
  env: Record<string, string | undefined>,
): { needles: Needle[]; notices: string[] };
export function fingerprint(text: string): string;
export function readIgnoreFile(path: string): Set<string>;
export function scanText(
  text: string,
  file: string,
  search: Search,
  state?: { binary: number; ignored: number },
): Finding[];
export function scanBuffer(
  buffer: Buffer,
  file: string,
  search: Search,
  state?: { binary: number; ignored: number },
): Finding[];
export function scanArtifacts(options: { dirs?: string[]; root: string; search: Search }): {
  findings: Finding[];
  notices: string[];
  scanned: number;
  binary: number;
  ignored: number;
};
export function ignoredFingerprints(packs: string[], root: string): Set<string>;
