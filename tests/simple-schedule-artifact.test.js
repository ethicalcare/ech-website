import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
test('simple schedule has a separate server adapter and forward SQL',()=>{
 assert.equal(existsSync(new URL('../lib/admin/operations-simple-schedule.js',import.meta.url)),true);
 assert.equal(existsSync(new URL('../migrations/20261208000200_simple_schedule.sql',import.meta.url)),true);
});
