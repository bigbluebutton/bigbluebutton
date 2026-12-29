import assert from 'node:assert/strict';
import test from 'node:test';
import {fileUploadFilename} from '../lib/utils/file-upload-url.js';

const meetingId = 'meeting-123';
const uploadId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const valid = `/bigbluebutton/fileUpload/meeting-123/${uploadId}.png`;

test('accepts the canonical image upload URL', () => {
  assert.equal(fileUploadFilename(valid, meetingId), `${uploadId}.png`);
});

for (const [name, url] of [
  ['another meeting', valid.replace(meetingId, 'meeting-456')],
  ['protocol relative URL', `//host${valid}`],
  ['backslash host', `/\\host${valid}`],
  ['absolute URL', `https://example.test${valid}`],
  ['data URL', 'data:image/png;base64,AA=='],
  ['parent segment', valid.replace('meeting-123', '..')],
  ['uppercase id', valid.replace('0f8f', '0F8F')],
  ['non-hex id', valid.replace('0f8f', '0g8f')],
  ['non-v4 id', valid.replace('-469f-', '-369f-')],
  ['short id', valid.replace(uploadId, '0f8fad5b')],
  ['long extension', valid.replace('.png', '.abcdef')],
  ['unsupported extension', valid.replace('.png', '.svg')],
  ['query', `${valid}?x=1`],
  ['fragment', `${valid}#x`],
  ['space suffix', `${valid} `],
  ['tab suffix', `${valid}\t`],
  ['newline suffix', `${valid}\n`],
]) {
  test(`rejects ${name}`, () => {
    assert.equal(fileUploadFilename(url, meetingId), null);
  });
}
