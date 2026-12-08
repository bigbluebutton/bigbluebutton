import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isDeclaredImageTypeAllowed, lastExtension, matchingExtension, pathnameOf, truncateToOneDecimal,
  uploadFailureReason,
} from '../imports/ui/services/file-upload/logic';

test('takes the last extension unless the type labels a compound extension', () => {
  assert.equal(lastExtension('my.photo.png'), 'png');
  assert.equal(lastExtension('Screenshot 2026-12-07 at 10.30.15.png'), 'png');
  assert.equal(matchingExtension('archive.tar.gz', {
    mime: 'application/gzip', extensions: ['gz', 'tar.gz'], group: 'file', labelFromName: true,
  }), 'tar.gz');
  assert.equal(matchingExtension('archive.tar.gz', {
    mime: 'application/gzip', extensions: ['tar.gz'], group: 'file',
  }), '');
});

test('signs only the pathname for relative and absolute bbbWebBase values', () => {
  assert.equal(pathnameOf('/bigbluebutton/fileUpload/upload', 'https://bbb.example'), '/bigbluebutton/fileUpload/upload');
  assert.equal(pathnameOf('https://cluster.example/bigbluebutton/fileUpload/upload', 'https://bbb.example'), '/bigbluebutton/fileUpload/upload');
});

test('translates body and status upload failures', () => {
  assert.equal(uploadFailureReason(422, 'unreadable_dimensions'), 'unsupported-type');
  assert.equal(uploadFailureReason(401), 'unauthorized');
  assert.equal(uploadFailureReason(403), 'unauthorized');
  assert.equal(uploadFailureReason(413), 'too-large');
  assert.equal(uploadFailureReason(500), 'upload-failed');
});

test('truncates displayed megabytes at one decimal place', () => {
  assert.equal(truncateToOneDecimal(5000 / 1024), '4.8');
  assert.equal(truncateToOneDecimal(5), '5');
});

test('accepts a declared image type from any enabled image row', () => {
  const types = [
    { mime: 'image/jpeg', extensions: ['jpg'], group: 'image' as const },
    { mime: 'image/png', extensions: ['png'], group: 'image' as const },
  ];
  assert.equal(isDeclaredImageTypeAllowed('image/png', types), true);
  assert.equal(isDeclaredImageTypeAllowed('image/svg+xml', types), false);
});
