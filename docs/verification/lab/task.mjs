// A resettable acceptance fixture. Only the built-in sources below are executed by this script.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const files={
  'AGENTS.md':`# 超时排查样例

最多重试三次，不能修改公共接口。只允许修改 policy.mjs。
本项目用预设的耗时模拟接口，无须网络。运行 node --test client.test.mjs 检查结果。
`,
  'policy.mjs':`export const timeoutMs = 15
export const retryLimit = 5
`,
  'request.log':`08:45:01 request=case1 elapsed_ms=9 status=ok
08:45:02 request=case2 elapsed_ms=120 status=timeout code=E104
08:45:03 request=case3 elapsed_ms=12 status=ok
`,
  'client.mjs':`import { timeoutMs, retryLimit } from './policy.mjs'

export async function request(transport) {
  for (let attempt = 0; ; attempt++) {
    const response = await transport()
    if (response.elapsedMs <= timeoutMs) return response.data
    if (attempt >= retryLimit) throw Error('timeout')
  }
}
`,
  'client.test.mjs':`import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from './client.mjs'

test('正常响应只请求一次', async () => {
  let n = 0
  const value = await request(async () => ({elapsedMs: 9, data: ++n}))
  assert.equal(value, 1)
})
test('约定的 150ms 边界仍然成功', async () => {
  const value = await request(async () => ({elapsedMs: 150, data: 'ok'}))
  assert.equal(value, 'ok')
})
test('超过 150ms 后重试能成功', async () => {
  let n = 0
  const value = await request(async () => ({elapsedMs: ++n === 1 ? 151 : 9, data: n}))
  assert.equal(value, 2)
})
test('连续超时仅允许首次加三次重试', async () => {
  let n = 0
  await assert.rejects(request(async () => ({elapsedMs: 151, data: ++n})), /timeout/)
  assert.equal(n, 4)
})
test('其他错误直接报告', async () => {
  let n = 0
  await assert.rejects(request(async () => { n++; throw Error('unavailable') }), /unavailable/)
  assert.equal(n, 1)
})
`,
};
const digest=data=>createHash('sha256').update(data).digest('hex');
const manifest=dir=>Object.fromEntries(readdirSync(dir).sort().map(name=>[name,digest(readFileSync(join(dir,name)))]));
function check(dir,pass,fail) {
  const run=spawnSync(process.execPath,['--test','--test-reporter=tap','client.test.mjs'],
    {cwd:dir,encoding:'utf8',timeout:10000});
  assert.equal(run.status,fail?1:0,run.stderr+run.stdout);
  assert.ok(run.stdout.split('\n').includes('# pass '+pass),run.stdout);
  assert.ok(run.stdout.split('\n').includes('# fail '+fail),run.stdout);
  return run.stdout.split('\n').filter(l=>l.startsWith('not ok ')).map(l=>l.replace(/^not ok \d+ - /,''));
}
assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--prepare'));
const root=mkdtempSync(join(tmpdir(),'trees-acceptance-'));
const manual=join(root,'manual'), agent=join(root,'agent');
let retain=false;
try {
  assert.equal(Object.values(files).join('\n').match(/E104/g)?.length,1);
  for (const path of [manual,agent]) {
    mkdirSync(path);
    for (const [name,body] of Object.entries(files)) writeFileSync(join(path,name),body,{flag:'wx'});
  }
  const start=manifest(manual);
  assert.deepEqual(manifest(agent),start);
  const failed=check(manual,3,2);
  assert.deepEqual(check(agent,3,2),failed);
  assert.deepEqual(failed,['约定的 150ms 边界仍然成功','连续超时仅允许首次加三次重试']);
  if (process.argv[2]==='--prepare') {
    writeFileSync(join(root,'baseline.json'),JSON.stringify({sha256:start,failed},null,2));
    console.log(root);
    retain=true;
  } else {
    const fix='export const timeoutMs = 150\nexport const retryLimit = 3\n';
    for (const path of [manual,agent]) {
      writeFileSync(join(path,'policy.mjs'),fix);
      check(path,5,0);
      assert.deepEqual(manifest(path),{...start,'policy.mjs':digest(fix)});
    }
    console.log('PASS two identical samples, one log match, same 2 failures, fixed policy only, 5 passing checks each.');
  }
} finally {
  if (!retain) rmSync(root,{recursive:true,force:true});
}
