import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/** SPEC-2: the pinned spec copy is `agt-webapp-spec.md` at tag v8.1.0, byte for byte, and AGENTS.md names it. */
describe('the pinned spec copy (SPEC-2, DOC-2)', () => {
  it('is the v8.1.0 release file', () => {
    const sha256 = createHash('sha256').update(readFileSync('docs/agt-webapp-spec.md')).digest('hex');
    assert.equal(sha256, 'c048306df703989094d2ae77adbe69ec0c615b269e001277912270fb91c4718d');
  });

  it('registers the dispatch slug and its default port (NAME-1)', () => {
    assert.match(readFileSync('docs/agt-webapp-spec.md', 'utf8'),
      /\| `dispatch` \| AGT Dispatch \| `agtdarkshadow04\/agt_dispatch` \| 8084 \| SQLite \|/);
  });

  it('is named with its version and tag in AGENTS.md, and CLAUDE.md only imports AGENTS.md', () => {
    const agents = readFileSync('AGENTS.md', 'utf8');
    assert.match(agents, /\[AGT Web Application Specification\]\(docs\/agt-webapp-spec\.md\) v8\.1\.0/);
    assert.match(agents, /agtdarkshadow04\/agt_webapp_specification@v8\.1\.0/);
    assert.equal(readFileSync('CLAUDE.md', 'utf8').trim(), '@AGENTS.md');
  });
});
