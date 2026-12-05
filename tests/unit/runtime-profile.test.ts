import { expect, it } from 'vitest';
import config from '../../public/config.json';
import { DEFAULTS } from '../../src/api/contract';
import { estimate, GiB } from '../../src/estimates/memory';
import { runtimeProfile, selectProfile, profileDescription } from '../../src/estimates/runtime-profile';

it.each(['base', 'turbo'] as const)('binds the corrected nominal capacity and dated source to the configured %s endpoint', model => {
  const configured = runtimeProfile(config.models[model])!;
  const selected = selectProfile(configured.endpointId, configured, undefined);
  expect(selected.profile.gpuGiB).toBe(48);
  expect(profileDescription(selected.profile, false, selected.configured)).toContain('AMPERE_48');
  expect(profileDescription(selected.profile, false, selected.configured)).toContain(config.models[model].profileCheckedAt);
});

it.each(['base', 'turbo'].flatMap(model => [{ references: 0, resolution: 512, count: 1, width: 512 },
  { references: 10, resolution: 512, count: 4, width: 1024 },
  { references: 4, resolution: 1024, count: 4, width: 1024 }].map(fixture => ({ ...fixture, model: model as 'base' | 'turbo' }))))
  ('does not advertise a physical batch beyond the corrected pool: $references references', fixture => {
    const profile = runtimeProfile(config.models[fixture.model])!.profile;
    const result = estimate({ ...DEFAULTS, prompt: 'Reference test', seed: '43000', num_images: fixture.count,
      width: fixture.width, height: fixture.width, output_resolution: fixture.resolution },
    Array.from({ length: fixture.references }, () => ({ width: 1024, height: 1024 })), profile);
    expect(result.memoryRoute).toBe('sequential');
    if (fixture.count > 1) expect(result.safeParallelPeak).toBeGreaterThan(48 * GiB);
  });

it('keeps explicit browser overrides and identifies the corrected server default', () => {
  const configured = runtimeProfile(config.models.turbo)!;
  const selected = selectProfile(configured.endpointId, configured, { ...configured.profile, gpuGiB: 80 });
  expect(selected.profile.gpuGiB).toBe(80); expect(selected.manual).toBe(true);
  const note = profileDescription(selected.profile, selected.manual, selected.configured);
  expect(note).toContain('Browser override: 80 GiB'); expect(note).toContain('Endpoint default: 48 GiB');
});

it.each(['base', 'turbo'] as const)('never applies the %s capacity or provenance to a custom endpoint', model => {
  const selected = selectProfile('another-worker', runtimeProfile(config.models[model]), undefined);
  expect(selected.configured).toBeUndefined();
  expect(profileDescription(selected.profile, selected.manual, selected.configured)).toContain('Unverified fallback');
  expect(runtimeProfile({ ...config.models.turbo, endpointId: '' })).toBeUndefined();
});

it('labels undated configuration as unverified instead of claiming GPU telemetry', () => {
  const configured = runtimeProfile({ ...config.models.turbo, profileCheckedAt: 'invalid' })!;
  expect(configured.checkedAt).toBeUndefined();
  expect(profileDescription(configured.profile, false, configured)).toContain('verification date are unavailable');
});
