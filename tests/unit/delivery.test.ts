import { describe, expect, it } from 'vitest';
import { parseDelivery, missingImageMessage, missingImageStatus } from '../../src/api/delivery';
import { ResultsPanel } from '../../src/components/results';
import { DEFAULTS } from '../../src/api/contract';
import type { SavedJob } from '../../src/api/jobs';

describe('per-seed delivery outcomes', () => {
  it('keeps damaged originals unavailable without claiming they were never generated or saved', () => {
    const row = { seed: '42', generated: true, returned: false, recovery_saved: false, reason: 'recovery_unavailable' };
    const job = { id: 'ep:job', runpodId: 'job', endpoint: 'ep', status: 'COMPLETED', created: 1,
      input: DEFAULTS, deliverySeeds: parseDelivery([row]) } as SavedJob;
    expect(missingImageStatus(job, '42')).toBe('unavailable');
    expect(missingImageMessage(job, '42')).toContain('saved original is unavailable');
    expect(missingImageMessage(job, '42')).not.toContain('was not generated');
    expect(() => parseDelivery([{ ...row, recovery_saved: true }])).toThrow('Inconsistent');
    job.pendingResults = [{ seed: '42', blob: new Blob(['received']), width: 1, height: 1, mime: 'image/png' }];
    expect(missingImageStatus(job, '42')).toBe('recoverable');
  });
  it('describes received pending bytes and builds recovery cards even with a random request seed', () => {
    for (const seed of ['42', '-1']) {
      const job = { id: 'ep:job', runpodId: 'job', endpoint: 'ep', status: 'WORKER_ERROR', created: 0,
        input: { ...DEFAULTS, prompt: 'fixture', seed }, results: [], returnedSeeds: ['42'], decodeFailures: true,
        pendingResults: [{ seed: '42', blob: new Blob(['received']), width: 1, height: 1, mime: 'image/png' }],
      } satisfies SavedJob;
      expect(missingImageMessage(job, '42')).toContain('generated and received');
      expect(missingImageMessage(job, '42')).not.toContain('not generated');
      expect(missingImageStatus(job, '42')).toBe('recoverable');
      const panel = new ResultsPanel({} as HTMLElement);
      let cells: import('../../src/components/results').CollectionCell[] = [];
      panel.showCollection = (_id, actual) => { cells = actual; };
      panel.show(job, { async reference() {}, async inpaint() {}, async reuse() {} });
      expect(cells).toHaveLength(1);
      expect(cells[0]).toMatchObject({ seed: '42', status: 'recoverable' });
      expect(cells[0].error).toContain('could not be decoded locally');
    }
  });

  it('separates missing received bytes from actual omissions and preserves original-recovery guidance', () => {
    const make = (row: unknown) => ({ id: 'e:j', runpodId: 'j', endpoint: 'e', status: 'COMPLETED', created: 0,
      input: DEFAULTS, deliverySeeds: parseDelivery([row]) } as SavedJob);
    const returned = make({ seed: '42', generated: true, returned: true, recovery_saved: false, reason: 'returned' });
    expect(missingImageMessage(returned, '42')).toContain('unavailable locally');
    expect(missingImageStatus(returned, '42')).toBe('unavailable');
    for (const reason of ['not_generated', 'size_limit', 'encoding_failed'] as const) {
      const omitted = make({ seed: '42', generated: reason !== 'not_generated', returned: false,
        recovery_saved: false, reason });
      expect(missingImageStatus(omitted, '42')).toBe('omitted');
      expect(missingImageMessage(omitted, '42')).toContain(reason === 'not_generated' ? 'not generated' :
        reason === 'size_limit' ? 'did not fit' : 'encoding failed');
    }
    returned.deliverySeeds![0].recovery_saved = true;
    returned.pendingResults = [{ seed: '42', blob: new Blob(['received bytes']), width: 1, height: 1, mime: 'image/png' }];
    expect(missingImageMessage(returned, '42')).toContain('could not be decoded locally');
    expect(missingImageMessage(returned, '42')).toContain('original is also saved');
  });

  it('preserves maximum integer seeds and explains a saved omission', () => {
    const rows = parseDelivery([{seed: '9223372036854775807', generated:true, returned:false, recovery_saved:true, reason:'size_limit'}]);
    const job = {id:'endpoint:job',runpodId:'job',endpoint:'endpoint',status:'COMPLETED',created:0,input:DEFAULTS,deliverySeeds:rows} as SavedJob;
    expect(rows![0].seed).toBe('9223372036854775807');
    expect(missingImageMessage(job, rows![0].seed)).toContain('saved on the worker recovery volume');
    expect(missingImageMessage(job, rows![0].seed)).toContain('Recover the original');
  });
  it('rejects duplicate or inconsistent seed identities', () => {
    const row = {seed:'42',generated:true,returned:true,recovery_saved:false,reason:'returned'};
    expect(() => parseDelivery([row,row])).toThrow('duplicate');
    expect(() => parseDelivery([{...row, generated:false}])).toThrow('Inconsistent');
    expect(parseDelivery(undefined)).toBeUndefined();
  });
});
