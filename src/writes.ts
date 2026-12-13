import { unlink, writeFile } from 'node:fs/promises';

// One switch file is read, changed and renamed by one request at a time. Two clicks close together
// would otherwise both read the old file and the second rename would drop the first change. The
// folder switch route queues the catalog file here too.
const held = globalThis as { __mcpThreadWrites?: Map<string, Promise<unknown>> };
const queue = (held.__mcpThreadWrites ??= new Map());

export function oneAtATime<T>(file: string, work: () => Promise<T>): Promise<T> {
  const before = queue.get(file) ?? Promise.resolve();
  const mine = before.then(work, work);
  const settled = mine.catch(() => {});
  queue.set(file, settled);
  void settled.then(() => {
    if (queue.get(file) === settled) queue.delete(file);
  });
  return mine;
}

export type SwitchOutcome = { ok: true; line: string } | { ok: false; status: number; reason: string };

export async function writeLock(file: string) {
  const lock = file + '.loadout-lock';
  await writeFile(lock, '', { flag: 'wx', mode: 0o600 });
  return () => unlink(lock).catch(() => {});
}
