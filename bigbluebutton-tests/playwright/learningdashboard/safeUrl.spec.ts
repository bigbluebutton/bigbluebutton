/* eslint-disable no-script-url -- the javascript: URLs are the inputs being rejected */
import { expect, test } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DATA_URL_PROTOCOLS, LINK_PROTOCOLS, toSafeUrl } = require('../../../bbb-learning-dashboard/src/safeUrl');

const PAGE = 'https://bbb.example.com/learning-analytics-dashboard/?dataFetchUrl=x';

test.describe('Learning Dashboard URLs from the page address and the data', { tag: '@ci' }, () => {
  test('keeps http(s) data URLs, with their own query string', () => {
    const presigned =
      'https://storage.example.com/m1/learning_dashboard_data.json?X-Amz-Credential=a%2Fb&X-Amz-Signature=c';
    expect(toSafeUrl(presigned, DATA_URL_PROTOCOLS, PAGE)).toBe(presigned);
    expect(toSafeUrl('http://storage.example.com/r.json', DATA_URL_PROTOCOLS, PAGE)).toBe(
      'http://storage.example.com/r.json',
    );
    expect(toSafeUrl('stored/r.json', DATA_URL_PROTOCOLS, PAGE)).toBe(
      'https://bbb.example.com/learning-analytics-dashboard/stored/r.json',
    );
  });

  test('drops other schemes and values that are not URLs', () => {
    [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      '\tjava\nscript:alert(1)',
      'data:application/json,{}',
      'blob:https://bbb.example.com/1',
      'ftp://example.com/r.json',
      'mailto:a@example.com',
      'http://[',
      '',
      undefined,
      null,
      42,
      {},
    ].forEach((value) => expect(toSafeUrl(value, DATA_URL_PROTOCOLS, PAGE)).toBe(''));
  });

  test('links from the data allow http(s) and mailto only', () => {
    expect(toSafeUrl('https://docs.example.com/ld', LINK_PROTOCOLS, PAGE)).toBe('https://docs.example.com/ld');
    expect(toSafeUrl('mailto:feedback@example.com', LINK_PROTOCOLS, PAGE)).toBe('mailto:feedback@example.com');
    ['javascript:alert(1)', 'vbscript:x', 'data:text/html,x', 'tel:123'].forEach((value) =>
      expect(toSafeUrl(value, LINK_PROTOCOLS, PAGE)).toBe(''),
    );
  });
});
