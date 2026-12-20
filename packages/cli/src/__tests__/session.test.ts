import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readCredential, writeCredential } from '../lib/session.js';

describe('session store shared with the MCP server', () => {
  const previous = process.env.XDG_CONFIG_HOME;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sapiom-session-'));
    process.env.XDG_CONFIG_HOME = dir;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the MCP `environments` map when a profile is written', () => {
    const file = path.join(dir, 'sapiom', 'credentials.json');
    const mcpStore = { currentEnvironment: 'production', environments: { production: { appURL: 'a', apiURL: 'b' } } };
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(mcpStore));

    expect(readCredential()).toBeNull();
    writeCredential({ apiKey: 'sk-cli' });

    const written = JSON.parse(readFileSync(file, 'utf8'));
    expect(written.environments).toEqual(mcpStore.environments);
    expect(written.currentEnvironment).toBe('production');
    expect(written.profiles.default.apiKey).toBe('sk-cli');
  });
});
