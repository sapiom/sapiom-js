import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

it('lets a strict TypeScript consumer import buildProgram from the built package', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sapiom-cli-types-'));
  try {
    const scope = join(dir, 'node_modules', '@sapiom');
    mkdirSync(scope, { recursive: true });
    symlinkSync(resolve(__dirname, '../..'), join(scope, 'cli'), 'junction');
    writeFileSync(
      join(dir, 'consumer.mts'),
      `import { buildProgram } from '@sapiom/cli';
const program = buildProgram();
program.parse(['node', 'sapiom', '--help']);
// @ts-expect-error An untyped program would allow arbitrary methods.
program.noSuchMethod();
`,
    );
    execFileSync(
      process.execPath,
      [require.resolve('typescript/bin/tsc'), '--strict', '--noEmit', '--module', 'NodeNext', 'consumer.mts'],
      { cwd: dir, stdio: 'inherit' },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
