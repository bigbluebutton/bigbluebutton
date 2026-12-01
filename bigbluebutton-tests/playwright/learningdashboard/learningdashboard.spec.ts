import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { initializePages } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { constants as c } from '../parameters/constants';
import { LearningDashboard } from './learningdashboard';

test.describe.parallel('Learning Dashboard', { tag: '@ci' }, () => {
  let learningDashboard: LearningDashboard;

  test.beforeEach(async ({ browser, context }, testInfo) => {
    learningDashboard = new LearningDashboard(browser, context);
    await initializePages(learningDashboard, browser, { createParameter: c.recordMeeting, testInfo });
    await learningDashboard.getDashboardPage();
  });

  test('Check message', async () => {
    await learningDashboard.writeOnPublicChat();
  });

  test('User Time On Meeting', async () => {
    await learningDashboard.userTimeOnMeeting();
  });

  // eslint-disable-next-line no-empty-pattern
  test('Polls', async ({}, testInfo) => {
    await learningDashboard.initUserPage(learningDashboard.modPage.context, { isRecording: true, testInfo });
    await learningDashboard.polls();
  });

  test('Basic Infos', async () => {
    await learningDashboard.basicInfos();
  });

  test('Overview', async () => {
    await learningDashboard.overview();
  });

  test('Download Session Learning Dashboard', async () => {
    await learningDashboard.downloadSessionLearningDashboard();
  });

  test('Unsupported locale uses the packaged fallback', async () => {
    const { page } = learningDashboard.dashboardPage;
    const localeRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/html5client/locales/')) localeRequests.push(request.url());
    });
    const dashboardUrl = new URL(page.url());
    dashboardUrl.searchParams.set('lang', 'not-a-packaged-locale');
    await page.goto(dashboardUrl.toString());

    const downloadButton = page.locator(e.downloadSessionLearningDashboard);
    await expect(downloadButton).toBeVisible();
    await Promise.all([page.waitForEvent('download'), downloadButton.click()]);

    const packagedEnglishLocale = new URL('/html5client/locales/en.json', dashboardUrl).toString();
    expect(localeRequests.length).toBeGreaterThan(0);
    expect(localeRequests.every((url) => url === packagedEnglishLocale)).toBeTruthy();
  });

  test('Region locale keeps Intl formatting', async () => {
    const { page } = learningDashboard.dashboardPage;
    const localeRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/html5client/locales/')) localeRequests.push(request.url());
    });
    const dashboardUrl = new URL(page.url());
    dashboardUrl.searchParams.set('lang', 'pt-BR');
    await page.goto(dashboardUrl.toString());

    await expect(page.locator(e.downloadSessionLearningDashboard)).toBeVisible();
    await expect(page.locator('[data-test="meetingDateDashboard"]')).toHaveText(/\d{1,2} de [a-zç]+\.? de \d{4}/i);
    const packagedRegionLocale = new URL('/html5client/locales/pt_BR.json', dashboardUrl).toString();
    expect(localeRequests).toContain(packagedRegionLocale);
  });

  test('Translated download label is rendered as text', async () => {
    const { page } = learningDashboard.dashboardPage;
    const translatedLabel = '<strong data-label-marker>Updated</strong>';
    await page.route(/\/html5client\/locales\/en\.json(?:\?.*)?$/, (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          'app.learningDashboard.downloadSessionDataLabel': 'Download Session Data',
          'app.learningDashboard.sessionDataDownloadedLabel': translatedLabel,
        }),
      }),
    );
    const dashboardUrl = new URL(page.url());
    dashboardUrl.searchParams.set('lang', 'en');
    await page.goto(dashboardUrl.toString());

    const downloadButton = page.locator(e.downloadSessionLearningDashboard);
    await Promise.all([page.waitForEvent('download'), downloadButton.click()]);
    const label = downloadButton.locator('span');
    await expect(label).toHaveText(translatedLabel);
    await expect(label.locator('[data-label-marker]')).toHaveCount(0);
  });
});
