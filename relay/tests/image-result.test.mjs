import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
const body = source.slice(source.indexOf('function resultContent('), source.indexOf('function escapeHtml('));
const validate = runInNewContext(body+'\nresultContent', {imageSchema:{name:'read_image'}});
const jpeg = {type:'image', mimeType:'image/jpeg', data:'/9j/2Q=='};
test('native image result',()=> {
  const result=validate('read_image','preview',false,jpeg);
  assert.equal(result[1].type,'image');
  assert.equal(result[1].data,jpeg.data);
});
test('legacy text result',()=>assert.equal(validate('run_shell_command','ok',false,undefined).length,1));
test('image error may be text only',()=>assert.equal(validate('read_image','disabled',true,undefined).length,1));
test('reject wrong tool, MIME, payload, error and missing image',()=>{
  assert.equal(validate('run_shell_command','ok',false,jpeg),null);
  assert.equal(validate('read_image','ok',false,{...jpeg,mimeType:'text/html'}),null);
  assert.equal(validate('read_image','ok',false,{...jpeg,data:'bad!'}),null);
  assert.equal(validate('read_image','ok',false,{...jpeg,data:'A'.repeat(600004)}),null);
  assert.equal(validate('read_image','ok',true,jpeg),null);
  assert.equal(validate('read_image','ok',false,undefined),null);
});
