import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
const schemaSource = source.slice(source.indexOf('const shellSchema ='), source.indexOf('const imageSchema ='));
const schema = runInNewContext(schemaSource + '\nshellSchema', {deviceField: {}});
const validator = source.match(/toolArgs\.command\.length <= \d+ && toolArgs\.command\.trim\(\) && !toolArgs\.command\.includes\("\\0"\)/)[0];
const valid = command => !!runInNewContext(validator, {toolArgs: {command}});

test('advertises the 65536 character limit', () => {
  assert.equal(schema.inputSchema.properties.command.maxLength, 65536);
});
test('accepts the exact limit and rejects one more', () => {
  assert.equal(valid('x'.repeat(65536)), true);
  assert.equal(valid('x'.repeat(65537)), false);
});
test('rejects whitespace and NUL', () => {
  assert.equal(valid('   '), false);
  assert.equal(valid('echo\0'), false);
});
