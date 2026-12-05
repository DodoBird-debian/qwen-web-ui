#!/usr/bin/env python3
"""Offline preflight: compare public endpoint defaults and an optional browser override with a known nominal capacity."""
import argparse
import json
from pathlib import Path


def check_profile(config, endpoint, gpu_gib, saved=None):
    candidates = [config, *config.get('models', {}).values()]
    profiles = [value for value in candidates if value.get('endpointId') == endpoint]
    if not profiles:
        raise ValueError('Endpoint is absent from the public configuration.')
    if any(value.get('gpuGiB') != gpu_gib for value in profiles):
        raise ValueError('Public GPU capacity disagrees with the supplied nominal capacity.')
    if saved is not None and saved.get('gpuGiB') != gpu_gib:
        raise ValueError('Saved browser capacity overrides the server default with a different value.')
    return profiles[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    parser.add_argument('--endpoint', required=True)
    parser.add_argument('--gpu-gib', required=True, type=float)
    parser.add_argument('--saved-profile', type=Path)
    args = parser.parse_args()
    if not 1 <= args.gpu_gib <= 1024:
        parser.error('Nominal capacity must be between 1 and 1024 GiB.')
    try:
        profile = check_profile(json.loads(args.config.read_text()), args.endpoint, args.gpu_gib,
                                json.loads(args.saved_profile.read_text()) if args.saved_profile else None)
    except (ValueError, OSError) as error:
        parser.exit(1, f'Profile preflight failed: {error}\n')
    print(f"Nominal capacity matches: {args.gpu_gib:g} GiB; pool: {profile.get('gpuPool', 'unverified')}; "
          f"last checked: {profile.get('profileCheckedAt', 'unverified')}.")
    print('Offline comparison only. Recheck the live GPU pool, browser override and CUDA memory before inference.')


if __name__ == '__main__':
    main()
