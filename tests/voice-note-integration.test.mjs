import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
test('existing notes surfaces use reusable voice input', () => {
 for (const name of ['SharedVisitActions','SharedFollowUpForm','RecordEditor']) {
  const source=readFileSync(`admin-src/app/shared/${name}.tsx`,'utf8');
  assert.match(source, /<VoiceNoteInput\b/, `${name} should use VoiceNoteInput`);
 }
});
