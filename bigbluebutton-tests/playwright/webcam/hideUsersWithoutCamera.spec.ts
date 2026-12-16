import { test } from '../core/setup/fixtures';
import {
  HIDE_USERS_WITH_GRID_DISABLED_PARAMETER,
  HIDE_USERS_WITHOUT_CAMERA_PARAMETER,
  HideUsersWithoutCamera,
  LAYOUT_VIEW_DISABLED_PARAMETER,
} from './hideUsersWithoutCamera';

// docs/docs/testing/release-testing.md#hide-participants-without-camera-automated
test.describe.parallel('Hide participants without camera', { tag: '@ci' }, () => {
  test('Moderator hides and restores camera-less tiles for the whole meeting', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, { testInfo });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.hideAndRestoreUsersWithoutCamera();
  });

  test('Meeting created with hideUsersWithoutCamera=true starts with camera-less tiles hidden', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, { createParameter: HIDE_USERS_WITHOUT_CAMERA_PARAMETER, testInfo });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.startWithUsersWithoutCameraHidden();
  });

  // docs/docs/testing/release-testing.md#hide-participants-without-camera-restore-the-presentation-partially-automated
  test('Hiding users with no camera shared restores the minimized presentation', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, { testInfo });
    await hideUsersWithoutCamera.initModPage2(context, { testInfo });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.restorePresentationWhenGridEmpties();
  });

  test('Presentation is restored when the last camera stops with users without camera hidden', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, { createParameter: HIDE_USERS_WITHOUT_CAMERA_PARAMETER, testInfo });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.restorePresentationWhenLastCameraStops();
  });

  test('Presentation stays minimized when the last camera stops with the webcam grid disabled', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, {
      createParameter: HIDE_USERS_WITH_GRID_DISABLED_PARAMETER,
      testInfo,
    });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.keepPresentationMinimizedWithGridDisabled();
  });

  test('Layout view button is hidden with disabledFeatures=layoutView', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const hideUsersWithoutCamera = new HideUsersWithoutCamera(browser, context);
    await hideUsersWithoutCamera.initModPage(page, { createParameter: LAYOUT_VIEW_DISABLED_PARAMETER, testInfo });
    await hideUsersWithoutCamera.initUserPage(context, { testInfo });
    await hideUsersWithoutCamera.layoutViewDisabled();
  });
});
