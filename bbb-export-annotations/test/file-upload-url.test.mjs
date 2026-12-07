import assert from 'node:assert/strict';
import test from 'node:test';
import {fileUploadFilename} from '../lib/utils/file-upload-url.js';

const meetingId = 'meeting-123';
const valid = '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png';

test('accepts the canonical image upload URL', () => {
  assert.equal(fileUploadFilename(valid, meetingId), '0f8fad5b-d9cb-469f-a165-70867728950e.png');
});

for (const [name, url] of [
  ['another meeting', valid.replace(meetingId, 'meeting-456')],
  ['protocol relative URL', '//host/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png'],
  ['backslash host', '/\\host/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png'],
  ['absolute URL', `https://example.test${valid}`],
  ['data URL', 'data:image/png;base64,AA=='],
  ['parent segment', valid.replace('meeting-123', '..')],
  ['uppercase id', valid.replace('0f8f', '0F8F')],
  ['non-hex id', valid.replace('0f8f', '0g8f')],
  ['short id', valid.replace('0f8fad5b-d9cb-469f-a165-70867728950e', '0f8fad5b')],
  ['unsupported extension', valid.replace('.png', '.svg')],
  ['query', `${valid}?x=1`],
  ['fragment', `${valid}#x`],
  ['space suffix', `${valid} `],
  ['tab suffix', `${valid}\t`],
  ['newline suffix', `${valid}\n`],
]) {
  test(`rejects ${name}`, () => assert.equal(fileUploadFilename(url, meetingId), null));
}
