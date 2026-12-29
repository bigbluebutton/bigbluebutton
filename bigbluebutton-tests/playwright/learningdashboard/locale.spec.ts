import { expect, test } from '@playwright/test';
import { readdirSync } from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { resolveLocale, SUPPORTED_LOCALES } = require('../../../bbb-learning-dashboard/src/locales');

test.describe('Learning Dashboard locale selection', { tag: ['@ci', '@cluster'] }, () => {
  test('accepts packaged locales after normalization', () => {
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('pt-br')).toBe('pt_BR');
    expect(resolveLocale('pt-BR')).toBe('pt_BR');
    expect(resolveLocale('pt_BR')).toBe('pt_BR');
  });

  test('allowlist matches the packaged locale files', () => {
    const localeDirectory = path.resolve(__dirname, '../../../bigbluebutton-html5/public/locales');
    const packagedLocales = readdirSync(localeDirectory)
      .filter((fileName) => fileName.endsWith('.json'))
      .map((fileName) => fileName.replace(/\.json$/, ''))
      .sort();
    expect([...SUPPORTED_LOCALES].sort()).toEqual(packagedLocales);
  });

  test('falls back for values outside the packaged locales', () => {
    const decodedValues = [
      '',
      'EN',
      'en-us',
      '__proto__',
      'constructor',
      '..',
      '/',
      '\\',
      '?',
      '#',
      '//example.invalid',
      'https://example.invalid',
      ' en ',
      '\u0000en',
      'x'.repeat(4096),
      new URLSearchParams('lang=%252F').get('lang'),
      new URLSearchParams('lang=%252E%252E').get('lang'),
    ];
    decodedValues.forEach((value) => expect(resolveLocale(value)).toBe('en'));
  });
});
