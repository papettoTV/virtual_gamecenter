import {test} from 'node:test';
import assert from 'node:assert/strict';
import {safeToolDiagnostics,sanitizeCommandFailure} from '../control/fixed-process.mjs';
import {failureReport} from '../control/postmerge-runner.mjs';
test('実行元の秘密値・レスポンス・任意パスを出さず、CFの数値コードと固定分類だけを残す',()=>{
 const r=safeToolDiagnostics('\x1b[31mAuthentication error\x1b[0m /accounts/private-account/workers/services/pulbase-staging failed [code: 10000] token=private-token /arbitrary-private/path',['private-token']);
 assert.deepEqual(r,{category:'authorization',apiCodes:[10000],endpoints:['worker-service'],hints:[]});assert.ok(!JSON.stringify(r).includes('private'));
 const masked=safeToolDiagnostics('[code: 12345]',['12345']);assert.deepEqual(masked.apiCodes,[]);
 const missing=safeToolDiagnostics('The following required secrets have not been set: PRIVATE_SECRET=secret');assert.equal(missing.category,'missing-secret');assert.ok(!JSON.stringify(missing).includes('PRIVATE_SECRET'));
});
test('診断結果の任意フィールド・文字列コードを失敗成果物へ流し込まない',()=>{
 const commandFailure={phase:'worker',exitCode:1,category:'authorization',apiCodes:[10000,'private',-1],endpoints:['worker-service','private'],raw:'private-token'};
 const report=failureReport({phase:'publication',sha:'a'.repeat(40),operationStatus:{workerOutcome:'unknown',commandFailure}});
 assert.deepEqual(report.commandFailure,{phase:'worker',exitCode:1,category:'authorization',apiCodes:[10000],endpoints:['worker-service'],hints:[]});assert.ok(!JSON.stringify(report).includes('private'));assert.equal(report.partialPublicationPossible,true);
 assert.equal(sanitizeCommandFailure(null),null);
});

test('元のCFエラーと後続の認証ハンドラ失敗を混同せず、固定の原因ヒントだけを返す',()=>{
 const r=safeToolDiagnostics('D1 Database\n[ERROR] /workers/scripts/pulbase-staging failed: Uncaught TypeError private-value [code: 10021]\n[ERROR] /user/tokens/verify Authentication error [code: 10000]');
 assert.equal(r.category,'script-validation');assert.deepEqual(r.apiCodes,[10021]);assert.deepEqual(r.endpoints,['worker-script']);assert.deepEqual(r.hints,['runtime-startup']);assert.ok(!JSON.stringify(r).includes('private'));
});


test('複数ERROR区画のAPI内部エラーを保持し、後続の認証失敗と秘密値を除く', () => {
 const output = [
  '[ERROR] A request to /accounts/private-account/workers/scripts/pulbase-staging/versions failed.',
  '[ERROR] An unknown error has occurred. [code: 10002] private-response',
  '[ERROR] /user/tokens/verify Authentication error [code: 10000] private-token',
 ].join('\n');
 const diagnostic = safeToolDiagnostics(output, ['private-token']);
 assert.deepEqual(diagnostic, {
  category: 'cloudflare-internal', apiCodes: [10002], endpoints: ['worker-script'], hints: [],
 });
 const report = failureReport({phase:'publication',sha:'a'.repeat(40),
  operationStatus:{workerOutcome:'unknown',commandFailure:{phase:'worker',exitCode:1,...diagnostic}}});
 assert.equal(report.commandFailure.category, 'cloudflare-internal');
 assert.deepEqual(report.commandFailure.apiCodes, [10002]);
 assert.ok(!JSON.stringify(report).includes('private'));
});
