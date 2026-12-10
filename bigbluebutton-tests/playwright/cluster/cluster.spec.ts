import { expect } from '@playwright/test';

import { isClusterRun, isCrossSiteClient } from '../core/cluster';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, UPLOAD_PDF_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { uploadSinglePresentation } from '../presentation/util';
import { getBlockNoteEditorLocator, startSharedNotesBlockNote } from '../sharednotes/blocknote/util';
import { Cluster } from './cluster';
import { TrafficLog, watchRecoveryScreen } from './util';

// The client served by a cluster proxy (docs/docs/administration/cluster-proxy.md): the join lands on
// the proxy, which serves the client files and the API index, and everything else the client needs
// comes from the node as cross-origin requests with credentials. These tests say which host answered
// what, and with which CORS headers. They need BBB_CLIENT_URL (see the README) and a node set up as
// the guide says; in CI .github/scripts/cluster-proxy-setup.sh does that.
test.describe('Cluster proxy', { tag: ['@ci', '@cluster'] }, () => {
  test.skip(!isClusterRun(), 'needs BBB_CLIENT_URL: the client served through a cluster proxy');

  test('The proxy serves the client and the node answers its requests', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const cluster = new Cluster(browser, context);
    const traffic = new TrafficLog(context, page);
    const recoveryScreenShown = await watchRecoveryScreen(page);
    await cluster.initModPage(page, { testInfo });
    const { modPage, node, client, mountPath } = cluster;

    expect(
      await page.evaluate(() => `${window.location.origin}${window.location.pathname}`),
      'the client should be served by the proxy',
    ).toBe(client.href);

    // the proxy forwards the API index, and nothing else but the client files
    const proxyPaths = traffic.requestsTo(client.hostname).map((url) => url.pathname);
    expect(proxyPaths, 'the API index should be fetched through the proxy').toContain(`${mountPath}/bigbluebutton/api`);
    const notTheClient = proxyPaths.filter(
      (path) =>
        !path.startsWith(`${mountPath}/html5client/`) &&
        path !== `${mountPath}/bigbluebutton/api` &&
        path !== '/favicon.ico',
    );
    expect(notTheClient, 'the proxy should serve only the client files and the API index').toEqual([]);

    expect(traffic.websocketsTo(node, /^\/graphql$/).length, 'GraphQL should connect to the node').toBeGreaterThan(0);

    const staticData = traffic.responsesTo(node, /^\/api\/rest\/meetingStaticData$/);
    expect(staticData.length, 'the meeting settings should be fetched from the node').toBeGreaterThan(0);
    staticData.forEach((response) => {
      expect(response.status, 'the node should answer the settings request').toBe(200);
      cluster.expectCorsForClient(response);
    });

    // the slide on the whiteboard, and the next ones the client preloads (fetch, with credentials)
    await modPage.hasElement(e.currentSlideImg, 'should show the current slide', ELEMENT_WAIT_LONGER_TIME);
    const slide = /^\/bigbluebutton\/presentation\/.+\/svg\/\d+$/;
    await expect
      .poll(() => traffic.responsesTo(node, slide).filter((response) => response.resourceType === 'fetch').length, {
        message: 'the next slides should be preloaded from the node',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    traffic.responsesTo(node, slide).forEach((response) => {
      expect(response.status, `${response.url.pathname} should be served`).toBe(200);
      cluster.expectCorsForClient(response);
    });
    expect(await recoveryScreenShown(), 'the whiteboard should not show its recovery screen').toBe(false);
  });

  test('Audio: the STUN servers and the media room come from the node', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const cluster = new Cluster(browser, context);
    const traffic = new TrafficLog(context, page);
    await cluster.initModPage(page, { shouldCloseAudioModal: false, testInfo });
    await cluster.modPage.joinMicrophone();
    const { node } = cluster;

    const stuns = traffic.responsesTo(node, /^\/bigbluebutton\/api\/stuns$/);
    expect(stuns.length, 'the STUN/TURN servers should be fetched from the node').toBeGreaterThan(0);
    stuns.forEach((response) => {
      expect(response.status, 'the node should answer the STUN/TURN request').toBe(200);
      cluster.expectCorsForClient(response);
    });
    expect(
      traffic.websocketsTo(node, /^\/(livekit|bbb-webrtc-sfu)\b/).length,
      'the media bridge should be joined on the node',
    ).toBeGreaterThan(0);
  });

  test('Presentation upload and download go to the node', async ({ browser, context, page }, testInfo) => {
    const cluster = new Cluster(browser, context);
    const traffic = new TrafficLog(context, page);
    await cluster.initModPage(page, { testInfo });
    const { modPage, node } = cluster;
    test.skip(!modPage.settings?.originalPresentationDownloadable, 'the original presentation download is disabled');

    await uploadSinglePresentation(modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME);
    const uploads = traffic
      .responsesTo(node, /^\/bigbluebutton\/presentation\/[^/]+\/upload$/)
      .filter((response) => response.method === 'POST');
    expect(uploads.length, 'the presentation should be uploaded to the node').toBeGreaterThan(0);
    uploads.forEach((response) => {
      expect(response.status, 'the node should accept the upload').toBe(200);
      // the upload sends no cookie; its token authenticates it
      cluster.expectCorsForClient(response, { credentials: false });
    });

    await modPage.waitAndClick(e.mediaAreaButton);
    await modPage.waitAndClick(e.managePresentations);
    await modPage.waitAndClick(e.presentationOptionsDownloadBtn);
    await modPage.waitAndClick(e.enableOriginalPresentationDownloadBtn);
    await modPage.press('Escape'); // closes the media sharing panel, which covers the download button
    await modPage.hasElement(e.presentationDownloadBtn, 'should display the presentation download button');
    const [downloadRequest] = await Promise.all([
      context.waitForEvent('request', {
        predicate: (request) => request.url().includes('/bigbluebutton/presentation/download/'),
        timeout: ELEMENT_WAIT_LONGER_TIME,
      }),
      modPage.waitAndClick(e.presentationDownloadBtn),
    ]);
    const downloadUrl = new URL(downloadRequest.url());
    expect(downloadUrl.hostname, 'the download link should point at the node').toBe(node);
    // with the cookies of the browser context: the session the node gave the client at the join
    const download = await page.request.get(downloadUrl.toString());
    expect(download.status(), 'the node should serve the download to the client session').toBe(200);
  });

  test('Shared notes collaborate and export through the node', async ({ browser, context, page }, testInfo) => {
    const cluster = new Cluster(browser, context);
    const traffic = new TrafficLog(context, page);
    await cluster.initModPage(page, { testInfo });
    const { modPage, node } = cluster;
    test.skip(!modPage.settings?.sharedNotesEnabled, 'shared notes are disabled');

    await startSharedNotesBlockNote(modPage);
    const editor = getBlockNoteEditorLocator(modPage);
    await editor.click();
    await editor.pressSequentially(e.message);
    await expect(editor, 'the typed note should be in the editor').toContainText(e.message);
    expect(
      traffic.websocketsTo(node, /^\/hocuspocus\/collaboration$/).length,
      'the notes should collaborate through the node',
    ).toBeGreaterThan(0);

    await modPage.waitAndClick(e.notesOptions);
    const [exportRequest] = await Promise.all([
      context.waitForEvent('request', {
        predicate: (request) =>
          request.url().includes('/hocuspocus/api/documents/') && request.url().includes('/export/pdf'),
        timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
      }),
      modPage.waitAndClick(e.exportNotesAsPDF),
    ]);
    const exportUrl = new URL(exportRequest.url());
    expect(exportUrl.hostname, 'the notes export should come from the node').toBe(node);
    const exported = await page.request.get(exportUrl.toString());
    expect(exported.status(), 'the node should serve the export to the client session').toBe(200);
  });

  test('Another origin is refused by bbb-web and by the GraphQL middleware', async ({ browser, context, page }) => {
    const cluster = new Cluster(browser, context);
    const { node } = cluster;
    // a page on an origin the node does not know, with the client's kind of requests
    await page.route('https://evil.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html><body>another origin</body></html>' }),
    );
    await page.goto('https://evil.test/');

    const stuns = await page.evaluate(async (url) => {
      try {
        const response = await fetch(url, { credentials: 'include' });
        return `answered with ${response.status}`;
      } catch (error) {
        return `refused: ${(error as Error).message}`;
      }
    }, `https://${node}/bigbluebutton/api/stuns?sessionToken=another-origin`);
    expect(stuns, 'bbb-web should not let another origin read its answers').toMatch(/^refused/);

    const graphql = await page.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const websocket = new WebSocket(url, 'graphql-transport-ws');
          const timer = setTimeout(() => {
            websocket.close();
            resolve('no answer');
          }, 10000);
          websocket.onopen = () => {
            clearTimeout(timer);
            websocket.close();
            resolve('opened');
          };
          websocket.onclose = () => {
            clearTimeout(timer);
            resolve('closed');
          };
        }),
      `wss://${node}/graphql`,
    );
    expect(graphql, 'the GraphQL middleware should refuse a websocket from another origin').toBe('closed');
  });

  test('The Learning Dashboard opens from the meeting-ended screen', async ({ browser, context, page }, testInfo) => {
    // The ended screen hands the dashboard its token in a cookie, which does not reach a node on
    // another site than the proxy (item 3 of the issue)
    test.fail(isCrossSiteClient(), 'https://github.com/bigbluebutton/bigbluebutton/issues/27074');
    const cluster = new Cluster(browser, context);
    await cluster.initModPage(page, { testInfo });
    const { modPage, node } = cluster;

    await modPage.waitAndClick(e.leaveMeetingDropdown);
    await modPage.waitAndClick(e.endMeetingButton);
    await modPage.waitAndClick(e.confirmEndMeetingButton);
    await modPage.hasElement(e.meetingEndedModal, 'should show the meeting ended screen', ELEMENT_WAIT_LONGER_TIME);
    const [dashboard] = await Promise.all([
      context.waitForEvent('page'),
      modPage.waitAndClick(e.meetingEndedDashboardButton),
    ]);
    expect(new URL(dashboard.url()).hostname, 'the dashboard should open on the node').toBe(node);
    // the header with the meeting's duration shows once the dashboard has the meeting's data
    await expect(
      dashboard.locator(e.meetingDurationTimeDashboard),
      'the dashboard should show the data of the ended meeting',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
  });
});
