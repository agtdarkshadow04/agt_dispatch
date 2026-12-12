import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { build } from 'esbuild';
import { SCHEMA_VERSION } from '../db';
import { LOG_SCHEMA_VERSION } from '../logs';
import { refusalMessage } from '../startup';

// SRV-8: the server refuses to start with exit code 1 and one clear line, never a stack trace.

describe('refusalMessage (SRV-8)', () => {
  it('gives the reason on one line, without a stack trace', () => {
    const error = new Error('Main database schema version 99 is newer than this application supports (1).\n    at x');
    assert.equal(refusalMessage(error), 'Refusing to start: Main database schema version 99 is newer than this application supports (1).');
    assert.equal(refusalMessage('A restore failed.'), 'Refusing to start: A restore failed.');
  });

  it('names the address for a port it cannot listen on', () => {
    const error = Object.assign(new Error('listen EADDRINUSE: address already in use'), { code: 'EADDRINUSE' });
    assert.equal(refusalMessage(error, { host: '127.0.0.1', port: 8084 }), 'Refusing to start: cannot listen on 127.0.0.1:8084 (EADDRINUSE).');
  });
});

describe('the server process (SRV-8)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-startup-'));
  // Inside the repository, so the bundle resolves its external packages from node_modules.
  const entry = path.resolve('.test-build/startup/server.mjs');

  after(() => rmSync(dir, { recursive: true, force: true }));

  before(async () => {
    await build({
      entryPoints: ['server/index.ts'], bundle: true, platform: 'node', target: 'node26', format: 'esm',
      packages: 'external', loader: { '.sql': 'text' }, outfile: entry, logLevel: 'silent',
    });
  });

  /** Starts the bundled server with its own data directory and config, and resolves with its exit code and output. */
  function start(name: string, config: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const dataDir = path.join(dir, name);
    const configFile = path.join(dir, `${name}.yaml`);
    writeFileSync(configFile, `storage:\n  dataDir: ${JSON.stringify(dataDir)}\n${config}`);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry], {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH, AGT_DISPATCH_CONFIG_FILE: configFile, AGT_DISPATCH_SETUP_PASSWORD: 'startup-test-setup-password' },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk: Buffer) => { stderr += String(chunk); });
      const timer = setTimeout(() => { child.kill(); reject(new Error(`the server did not exit: ${stdout}${stderr}`)); }, 15_000);
      child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
  }

  function assertRefused(result: { code: number | null; stderr: string }, reason: RegExp) {
    assert.equal(result.code, 1);
    const lines = result.stderr.trim().split('\n');
    assert.equal(lines.length, 1, `one line only: ${result.stderr}`);
    assert.match(lines[0], /^Refusing to start: /);
    assert.match(lines[0], reason);
  }

  it('refuses a database schema newer than the app supports', async () => {
    const dataDir = path.join(dir, 'newer');
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(path.join(dataDir, 'agt-dispatch.sqlite'));
    db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    assertRefused(await start('newer', ''), /newer than this application supports/);
  });

  it('refuses a log store schema newer than the app supports', async () => {
    const dataDir = path.join(dir, 'newer-logs');
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(path.join(dataDir, 'logs.sqlite'));
    db.pragma(`user_version = ${LOG_SCHEMA_VERSION + 1}`);
    db.close();
    assertRefused(await start('newer-logs', ''), /the log store .* cannot be opened/);
  });

  it('refuses a damaged database file', async () => {
    const dataDir = path.join(dir, 'damaged');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, 'agt-dispatch.sqlite'), 'not a database, only text '.repeat(100));
    assertRefused(await start('damaged', ''), /the database .* cannot be opened/);
  });

  it('refuses a port that is already in use', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address() as AddressInfo;
    try {
      assertRefused(await start('port', `server:\n  host: 127.0.0.1\n  port: ${port}\n`), new RegExp(`cannot listen on 127\\.0\\.0\\.1:${port} \\(EADDRINUSE\\)`));
    } finally {
      blocker.close();
    }
  });

  it('refuses an invalid config file', async () => {
    assertRefused(await start('config', 'server:\n  prot: 80\n'), /server\.prot/);
  });
});
