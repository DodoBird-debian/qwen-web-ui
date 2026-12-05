import { describe, expect, it } from 'vitest';
import * as db from '../../src/storage/db';
import { MemoryRepository } from '../../src/state/repository';
import { DEFAULTS } from '../../src/api/contract';
import type { SavedJob } from '../../src/api/jobs';

const frame = { seed: '42', blob: new Blob(['received pixels']), width: 1, height: 1, mime: 'image/png' };
const job = (id: string, created: number, status: string, extra: Partial<SavedJob> = {}): SavedJob => ({
  id, created, status, endpoint: 'retention', runpodId: id, input: { ...DEFAULTS, prompt: 'fixture' }, ...extra,
});

describe('retention protects every byte owner', () => {
  it('bounds empty failures separately from images, pending bytes, successful records and active jobs', async () => {
    await db.setPersistence(false);
    const protectedJobs: SavedJob[] = [];
    for (const [index, status] of ['FAILED', 'CANCELLED', 'TIMED_OUT', 'EXPIRED'].entries()) {
      protectedJobs.push(job(`decoded-${status}`, index, status, { results: [frame] }));
      protectedJobs.push(job(`pending-${status}`, index, status, { pendingResults: [frame], decodeFailures: true }));
    }
    protectedJobs.push(job('completed-empty', 100, 'COMPLETED'), job('worker-error-empty', 101, 'WORKER_ERROR'),
      job('active-empty', 102, 'IN_PROGRESS'));
    const empty = [1, 2, 3].map(i => job(`empty-${i}`, i + 10, 'FAILED'));
    try {
      for (const record of [...protectedJobs, ...empty]) await db.put('jobs', record);
      await db.trimHistory(2);
      for (const record of protectedJobs) expect(await db.getJob(record.id)).toBeDefined();
      expect(await db.getJob('empty-1')).toBeUndefined();
      expect(await db.getJob('empty-2')).toBeDefined();
      expect(await db.getJob('empty-3')).toBeDefined();
    } finally {
      for (const record of [...protectedJobs, ...empty]) await db.remove('jobs', record.id);
    }
  });

  it('checks the current record when removing a failure whose snapshot was previously empty', async () => {
    for (const extra of [{ results: [frame] }, { pendingResults: [frame] }, { status: 'IN_PROGRESS' }]) {
      const repository = new MemoryRepository();
      const empty = job('new-owner', 1, 'EXPIRED');
      await repository.put('jobs', empty);
      expect((await repository.summaries('jobs'))[0].status).toBe('EXPIRED');
      await repository.put('jobs', { ...empty, ...extra });
      expect(repository.removeEmptyFailure(empty.id)).toBe(false);
      expect(repository.get('jobs', empty.id)).toBeDefined();
    }
  });
});
