import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { executeJsx } from '../../src/executor/jsx-runner.js';
import { createServer } from '../../src/server.js';

vi.mock('../../src/executor/jsx-runner.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/executor/jsx-runner.js')>(),
  executeJsx: vi.fn(),
}));

it('forwards one ordered batch to Illustrator and returns the per-job successes and failures', async () => {
  const first = { name: 'Dots', artboard_index: 0, uuids: ['path-1', 'path-2'] };
  const second = { name: 'Stars', artboard_index: 1, uuids: ['path-3'] };
  const jobs = [first, second];
  const partial = {
    success: false,
    completed: 1,
    results: [
      { name: 'Dots', created: true, success: true, applied: first.uuids, failed: [] },
      { name: 'Stars', created: false, success: false, applied: [], failed: [{ uuid: 'path-3' }] },
    ],
  };
  const runner = vi.mocked(executeJsx);
  runner.mockResolvedValue(partial);

  const client = new Client({ name: 'pattern-test', version: '1.0.0' });
  const server = createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({
      name: 'illustrator_pattern', arguments: { action: 'create_apply_batch', jobs },
    });
    expect(runner).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      operation: 'create_apply_batch',
      jobs: jobs.map((job) => ({ ...job, temp_dir: expect.any(String), pattern_id: expect.any(String) })),
    }, { timeout: expect.any(Number) });
    expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: JSON.stringify(partial, null, 2) }] });

    const rejected = await client.callTool({
      name: 'illustrator_pattern',
      arguments: { action: 'create_apply_batch', jobs: [first, { ...second, uuids: ['path-2'] }] },
    });
    expect(rejected.isError).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});
