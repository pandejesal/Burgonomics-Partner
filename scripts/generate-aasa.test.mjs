import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateAasa } from './generate-aasa.mjs';
test('no team means no publishable association document', () => assert.equal(generateAasa(''), null));
test('placeholder and malformed team IDs cannot publish', () => {
 for (const id of ['TEAMID', 'bad team', '123']) assert.throws(() => generateAasa(id), /TEAM_ID/);
});
test('real team binds only the intended bundle', () => {
 const data = generateAasa('AB12CD34EF');
 assert.ok(JSON.stringify(data).includes('AB12CD34EF.com.burgonomics'));
 assert.equal(JSON.stringify(data).includes('TEAMID'), false);
});
test('this host\'s OWN app comes first, because Apple resolves details in order', () => {
 const details = generateAasa('AB12CD34EF').applinks.details;
 assert.equal(details.length, 2);
 // The partner repo's AASA is deployed with the partner hosting target, so a
 // /orders/* link must resolve to the partner app first (Apple: first match wins).
 assert.equal(details[0].appID, 'AB12CD34EF.com.burgonomics.partner');
 assert.deepEqual(details[0].paths, ['/orders/*', '/tickets/*']);
 assert.equal(details[1].appID, 'AB12CD34EF.com.burgonomics');
 assert.deepEqual(details[1].paths, ['/orders/*', '/menu/*', '/profile/*']);
});
