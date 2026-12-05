import { defaultProfile, normalizeProfile, type Offload, type Profile } from './profile';

export interface RuntimeProfile {
  endpointId: string;
  profile: Profile;
  source?: string;
  checkedAt?: string;
  gpuPool?: string;
}

/** Runtime capacity belongs to one configured endpoint, never to a model name alone. */
export function runtimeProfile(value: any): RuntimeProfile | undefined {
  const profile = normalizeProfile(value);
  if (!profile || typeof value.endpointId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value.endpointId)) return;
  const text = (value: unknown) => typeof value === 'string' && value.length <= 160 ? value : undefined;
  const checkedAt = text(value.profileCheckedAt);
  return { endpointId: value.endpointId, profile, source: text(value.profileSource),
    gpuPool: text(value.gpuPool), checkedAt: checkedAt && Number.isFinite(Date.parse(checkedAt)) ? checkedAt : undefined };
}

export function selectProfile(endpoint: string, configured: RuntimeProfile | undefined,
  saved: unknown, workerOffload?: Offload) {
  const manual = normalizeProfile(saved);
  const matching = configured?.endpointId === endpoint ? configured : undefined;
  const defaults = matching?.profile ?? defaultProfile;
  return { profile: manual ?? { ...defaults, offload: workerOffload ?? defaults.offload },
    manual: !!manual, configured: matching };
}

export function profileDescription(profile: Profile, manual: boolean, configured?: RuntimeProfile): string {
  const defaults = configured ? `Endpoint default: ${configured.profile.gpuGiB} GiB.` : 'No endpoint capacity has been verified.';
  if (manual) return `Browser override: ${profile.gpuGiB} GiB. ${defaults} Confirm this override before live testing; it survives changes to server defaults.`;
  if (!configured) return `Unverified fallback: ${profile.gpuGiB} GiB. Set the capacity for your worker before using batch advice.`;
  const provenance = configured.source && configured.checkedAt
    ? `${configured.source}${configured.gpuPool ? ` (${configured.gpuPool})` : ''}; last checked ${configured.checkedAt}.`
    : 'Source and verification date are unavailable; confirm this capacity before live testing.';
  return `${defaults} ${provenance} Nominal capacity; live CUDA memory is unavailable.`;
}
