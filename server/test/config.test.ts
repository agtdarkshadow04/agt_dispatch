import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ConfigError, DEFAULT_PORT, EDITABLE_SETTINGS, loadConfig, parseConfigText, resolveConfig } from '../config';

describe('config.yaml validation', () => {
  it('names the bad key for unknown keys and invalid values', () => {
    assert.throws(() => parseConfigText('server:\n  prot: 80\n'), (error: Error) =>
      error instanceof ConfigError && /server\.prot/.test(error.message));
    assert.throws(() => parseConfigText('site:\n  title: ""\n'), /site\.title/);
    assert.throws(() => parseConfigText('site:\n  supportUrl: javascript:alert(1)\n'), /site\.supportUrl/);
    assert.throws(() => parseConfigText('site:\n  publicUrl: javascript:alert(1)\n'), /site\.publicUrl/);
    assert.throws(() => parseConfigText('site:\n  publicUrl: https://dispatch.example.org/?a=1\n'), /site\.publicUrl/);
    assert.throws(() => parseConfigText('news:\n  pageSize: 5\n'), /news\.pageSize/);
    assert.throws(() => parseConfigText('news:\n  frontPageDays: 366\n'), /news\.frontPageDays/);
    assert.throws(() => parseConfigText('backup:\n  maxEntries: 0\n'), /backup\.maxEntries/);
    assert.throws(() => parseConfigText('altcha:\n  cost: 5000\n'), /altcha/, 'no anonymous writes, so no altcha keys');
    assert.throws(() => parseConfigText('a: [\n'), /not valid YAML/);
    assert.throws(() => parseConfigText('- 1\n'), /mapping/);
  });

  it('uses defaults when the file is missing or empty', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-config-'));
    const missing = loadConfig(path.join(dir, 'missing.yaml'));
    assert.equal(missing.rawText, null);
    assert.equal(missing.port, 8084, 'the registry port (§2.1)');
    assert.equal(DEFAULT_PORT, 8084);
    assert.equal(path.basename(missing.databaseFile), 'agt-dispatch.sqlite');
    writeFileSync(path.join(dir, 'config.yaml'), '# only comments\n');
    assert.deepEqual(loadConfig(path.join(dir, 'config.yaml')).file, {});
  });

  it('ships an example config that parses and documents every dashboard setting', () => {
    const text = readFileSync('config.example.yaml', 'utf8');
    const uncommented = text.split('\n').map((line) => line.replace(/^(\s*)# ?(?=[a-zA-Z]+:)/, '$1')).join('\n');
    parseConfigText(uncommented);
    for (const key of Object.keys(EDITABLE_SETTINGS)) {
      assert.ok(text.includes(`${key.split('.').pop()}:`), `${key} is documented`);
    }
  });

  it('has the Dispatch defaults for the site and news settings (plan §10)', () => {
    assert.equal(EDITABLE_SETTINGS['site.title'].default, 'AGT Dispatch');
    assert.equal(EDITABLE_SETTINGS['news.frontPageDays'].default, 60);
    assert.equal(EDITABLE_SETTINGS['news.pageSize'].default, 25);
  });

  it('keeps site.publicUrl in the config file only, without a trailing slash (CFG-5)', () => {
    assert.ok(!('site.publicUrl' in EDITABLE_SETTINGS));
    assert.equal(resolveConfig({}, null, 'config.yaml', '/tmp', {}).publicUrl, null);
    const file = parseConfigText('site:\n  publicUrl: https://dispatch.example.org/\n');
    assert.equal(resolveConfig(file, null, 'config.yaml', '/tmp', {}).publicUrl, 'https://dispatch.example.org');
  });

  it('reads the listen address from AGT_DISPATCH_SERVER_HOST unless config.yaml sets it (CFG-2)', () => {
    const env = { AGT_DISPATCH_SERVER_HOST: '0.0.0.0' };
    assert.equal(resolveConfig({}, null, 'config.yaml', '/tmp', env).host, '0.0.0.0');
    assert.equal(resolveConfig({ server: { host: '127.0.0.2' } }, null, 'config.yaml', '/tmp', env).host, '127.0.0.2');
    assert.equal(resolveConfig({}, null, 'config.yaml', '/tmp', {}).host, '127.0.0.1');
  });
});
