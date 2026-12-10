import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingIdFromDocumentName, parseFileUploadUrl } from '../src/common/fileUploadUrl.ts';

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
const valid = `/bigbluebutton/fileUpload/meeting-1/${uuid}.png`;

test('file upload URL accepts only a complete image URL for the document meeting', () => {
  assert.deepEqual(parseFileUploadUrl(valid, 'meeting-1'), {
    meetingId: 'meeting-1',
    fileName: `${uuid}.png`,
    extension: 'png',
  });

  for (const value of [
    `/bigbluebutton/fileUpload/meeting-2/${uuid}.png`,
    `//host${valid}`,
    `/\\host${valid}`,
    `https://host${valid}`,
    'data:image/png;base64,AA==',
    `/bigbluebutton/fileUpload/meeting-1/../${uuid}.png`,
    `/bigbluebutton/fileUpload/meeting-1/${uuid.toUpperCase()}.png`,
    `/bigbluebutton/fileUpload/meeting-1/${uuid.replace('0', 'g')}.png`,
    `/bigbluebutton/fileUpload/meeting-1/0f8fad5b.png`,
    `/bigbluebutton/fileUpload/meeting-1/${uuid}.svg`,
    `${valid}?sig=x`,
    `${valid}#x`,
    `${valid} `,
    `${valid}\t`,
    `${valid}\n`,
  ]) {
    assert.equal(parseFileUploadUrl(value, 'meeting-1'), undefined, value);
  }
});

test('document names expose only a valid meeting id', () => {
  assert.equal(meetingIdFromDocumentName('bn-document__meeting-1'), 'meeting-1');
  assert.equal(meetingIdFromDocumentName('bn-document__../meeting-1'), undefined);
  assert.equal(meetingIdFromDocumentName('meeting-1'), undefined);
});
