import { expect, it } from 'vitest';
import fixture from '../fixtures/seed-wire.json';
import { DEFAULTS } from '../../src/api/contract';
import { planSeries, planGrid } from '../../src/generation/plan';

it('serializes the exact six bodies checked by the worker parser without rounding or quoting integer seeds', () => {
  const input = { ...DEFAULTS, prompt: 'Exact identity fixture', seed: '9223372036854775806', width: 256, height: 256 };
  const plans = [planSeries(input, 6, 4), planGrid({ ...input, seed: '9223372036854775807' }, 'steps', '20,40', 'cfg', '1,2', '', 1)];
  const requests = plans.flatMap(plan => plan.requests);
  expect(requests.map(request => request.prepared.body)).toEqual(fixture.cases.map(entry => entry.body));
  expect(requests.map(request => request.cells.map(cell => cell.input.seed))).toEqual(fixture.cases.map(entry => entry.expectedSeeds));
  requests.forEach(request => expect(request.prepared.body).toMatch(/"seed":\d+(?:,|})/));
});
