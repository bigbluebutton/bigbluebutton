import { expect, Page as PlaywrightPage, test, WebSocketRoute } from '@playwright/test';

import { field, queryDocument, runMutation, runQuery, typedVarMutation } from '../core/apolloProbe';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import {
  CLASS_CREATE_PARAMETER,
  CLASS_ROOM_AS_CREATED,
  ensureProbe,
  expectRoomMode,
  expectRoomModeStable,
  openRoomModeTab,
  readRoomSettings,
  type RoomSettings,
  setRoomMode,
  switchToMeeting,
} from './roomMode';
import { hasPanel, pickOption, reloadsIntoRoom, RoomModePanel, startsRoom } from './roomModePanel';
import { NO_PRE_FLIGHT_INIT_OPTIONS, NO_ROOM_MODE_PANEL_INIT_OPTIONS, PRE_FLIGHT_CREATE_PARAMETER } from './util';

const MEETING_CREATE_PARAMETER = [
  PRE_FLIGHT_CREATE_PARAMETER,
  'lockSettingsDisablePublicChat=true',
  'lockSettingsLockOnJoin=false',
  'lockSettingsPresenterPolicy=requireApproval',
  'multiUserWhiteboardEnabled=true',
].join('&');

const MODE_CARDS = {
  class: e.preFlightRoomModeClass,
  meeting: e.preFlightRoomModeMeeting,
};

type RoomModeName = keyof typeof MODE_CARDS;

// The class preset's values. The guest policy is not one of them: it stays as created,
// the suite's server default.
export const CLASS_APPLIED: RoomSettings = {
  roomMode: 'class',
  disablePublicChat: false,
  presenterPolicy: 'requireApproval',
  lockOnJoin: true,
  webcamsOnlyForModerator: false,
  multiUserWhiteboardEnabled: true,
  muteOnStart: true,
  isRecording: false,
  guestPolicy: 'ALWAYS_ACCEPT',
};

export const MEETING_APPLIED: RoomSettings = {
  ...CLASS_APPLIED,
  roomMode: 'meeting',
  presenterPolicy: 'freeForAll',
  multiUserWhiteboardEnabled: false,
};

// Before the join is confirmed the server refuses the lock settings: such a read is skipped.
const sampleRoomSettings = (page: Page) => readRoomSettings(page).catch(() => undefined);

const OWN_WHITEBOARD_QUERY = queryDocument([field('user_current', [field('whiteboardWriteAccess')])]);

export const readWhiteboardWriteAccess = async (page: Page): Promise<boolean> => {
  const data = await runQuery(page.page, OWN_WHITEBOARD_QUERY);
  const rows = data.user_current as { whiteboardWriteAccess: boolean }[];
  if (!rows?.length) throw new Error('user_current returned no rows');
  return rows[0].whiteboardWriteAccess;
};

const MODERATORS_QUERY = queryDocument([field('user', [field('isModerator'), field('disconnected')])]);

// Whether a moderator who closed the tab is still listed, before they expire.
const hasDisconnectedModerator = async (page: Page): Promise<boolean> => {
  const data = await runQuery(page.page, MODERATORS_QUERY);
  const rows = (data.user ?? []) as { isModerator: boolean; disconnected: boolean }[];
  return rows.some((row) => row.isModerator && row.disconnected);
};

const OWN_LOCKED_QUERY = queryDocument([field('user_current', [field('locked')])]);

export const readLocked = async (page: Page): Promise<boolean> => {
  const data = await runQuery(page.page, OWN_LOCKED_QUERY);
  const rows = data.user_current as { locked: boolean }[];
  if (!rows?.length) throw new Error('user_current returned no rows');
  return rows[0].locked;
};

// A change made by hand, the way the moderator's crowd actions make it.
export const setMuted = (page: Page, muted: boolean) =>
  runMutation(
    page.page,
    typedVarMutation('meetingSetMuted', {
      muted: { type: 'Boolean!', value: muted },
      exceptPresenter: { type: 'Boolean!', value: false },
    }),
  );

// The applier sends a mode and every setting it changes in this one request.
export const APPLY_ROOM_MODE_OPERATION = 'ApplyRoomMode';

export interface ApplyRoomModeSettings {
  lockSettings?: Record<string, boolean | string>;
  webcamsOnlyForModerator?: boolean;
  guestPolicy?: string;
  muteOnStart?: boolean;
  multiUserWhiteboard?: boolean;
  roomConfig?: Record<string, boolean>;
}

// A room mode applied straight through the API; `expectedRoomMode` is the claim
// ApplyRoomModeCmdMsg describes.
export const applyRoomMode = (
  page: Page,
  roomMode: string,
  settings: ApplyRoomModeSettings,
  expectedRoomMode?: string,
) =>
  runMutation(
    page.page,
    typedVarMutation('meetingApplyRoomMode', {
      roomMode: { type: 'String!', value: roomMode },
      ...(expectedRoomMode === undefined ? {} : { expectedRoomMode: { type: 'String', value: expectedRoomMode } }),
      settings: { type: 'json!', value: settings },
    }),
  );

interface ApplyRoomModeVariables {
  roomMode: string;
  expectedRoomMode?: string;
  settings: ApplyRoomModeSettings;
}

// The variables of an apply caught on its way to the server.
export const applyVariablesOf = (message: string | Buffer): ApplyRoomModeVariables =>
  (JSON.parse(message.toString()) as { payload: { variables: ApplyRoomModeVariables } }).payload.variables;

declare global {
  interface Window {
    recordedToasts?: string[];
  }
}

// Keeps the text of every toast attached from now on, so a toast that closes before a
// read still counts. Each toast is counted once, however often its node is attached.
export const recordToasts = (page: Page) =>
  page.page.evaluate((selector) => {
    window.recordedToasts = [];
    const seen = new WeakSet<Element>();
    new MutationObserver((mutations) => {
      mutations.forEach(({ addedNodes }) =>
        addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          const toasts = node.matches(selector) ? [node] : Array.from(node.querySelectorAll(selector));
          toasts.forEach((toast) => {
            if (seen.has(toast)) return;
            seen.add(toast);
            window.recordedToasts?.push(toast.textContent ?? '');
          });
        }),
      );
    }).observe(document.body, { childList: true, subtree: true });
  }, e.toastContainer);

export const ROOM_MODE_NOTICE = 'Room mode changed to ';
export const MODE_SET_NOTICE = 'Another moderator set the room mode first';
export const MODE_IN_USE_NOTICE = 'This room mode is already in use';

// One notice for the whole apply, and none for the settings it changed. akka sends the room
// mode's notice last, on the same stream: once it shows, nothing more of that apply arrives.
export const expectOneRoomModeNotice = async (page: Page, modeName: string, message: string) => {
  await expect
    .poll(
      async () => {
        const toasts = await page.page.evaluate(() => window.recordedToasts ?? []);
        return {
          roomMode: toasts.filter((text) => text.includes(`${ROOM_MODE_NOTICE}${modeName}`)).length,
          settings: toasts.filter((text) => !text.includes(ROOM_MODE_NOTICE)),
        };
      },
      { message, timeout: ELEMENT_WAIT_LONGER_TIME },
    )
    .toEqual({ roomMode: 1, settings: [] });
};

export interface RoutedOperation {
  id: string;
  client: WebSocketRoute;
  server: WebSocketRoute;
  message: string | Buffer;
}

// Every graphql socket of the page goes through here: a message of `operationName` is
// handed to `intercept` instead of the server, the rest is forwarded as is.
export const routeOperation = async (
  page: PlaywrightPage,
  operationName: string,
  intercept: (operation: RoutedOperation) => void,
) => {
  await page.routeWebSocket('**/graphql**', (client) => {
    const server = client.connectToServer();
    client.onMessage((message) => {
      if (!message.toString().includes(`"operationName":"${operationName}"`)) {
        server.send(message);
        return;
      }
      const { id } = JSON.parse(message.toString()) as { id: string };
      intercept({ id, client, server, message });
    });
    server.onMessage((message) => client.send(message));
  });
};

// The server takes the request, but the client reads an error as its answer. The server's own
// answer comes for a request the client already closed, and is ignored.
const answerWithErrorAfterSending = ({ id, client, server, message }: RoutedOperation) => {
  server.send(message);
  client.send(JSON.stringify({ id, type: 'next', payload: { errors: [{ message: 'forced' }] } }));
  client.send(JSON.stringify({ id, type: 'complete' }));
};

// The client's log in the console, which carries the messages and not their log codes.
const recordConsole = (page: PlaywrightPage): string[] => {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  return logs;
};

const expectUnconfirmed = async (logs: string[], unconfirmed: string, failed: string) => {
  const logged = (text: string) => logs.filter((log) => log.includes(text)).length;
  await expect
    .poll(() => logged(unconfirmed), {
      message: 'should log the change as sent but not confirmed',
      timeout: ELEMENT_WAIT_LONGER_TIME,
    })
    .toBe(1);
  expect(logged(failed), 'should not log the change as failed').toBe(0);
};

// The room opens anyway once ROOM_MODE_APPLY_TIMEOUT (15 s) passes after the join:
// the held request is released well before that.
const ROOM_MODE_HOLD_TIME = 3000;

// The room opens only once ROOM_MODE_APPLY_TIMEOUT (15 s) has passed after the join, so the
// waits for an open room after a held request cover that deadline; the constant scales with
// the suite's timeout multiplier.
const ROOM_OPEN_AFTER_DEADLINE_TIME = ELEMENT_WAIT_EXTRA_LONG_TIME * 2;

export class RoomModeApply extends RoomModePanel {
  // The moderator's pre-flight on a room created with `createParameter`, with a mode picked.
  private async picksMode(
    page: PlaywrightPage,
    mode: RoomModeName,
    createParameter: string,
    options: InitExtraPageOptionsProps,
  ) {
    await this.initModPageWithPanel(page, { createParameter, ...options });
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(MODE_CARDS[mode]);
  }

  // Applied once from the pre-flight: the moderator gets the class preset, a viewer who
  // joins later gets it too, and a reload applies nothing again.
  async appliesClassPresetOnce(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const applied: ApplyRoomModeSettings[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, ({ server, message }) => {
      applied.push(applyVariablesOf(message).settings);
      server.send(message);
    });

    await test.step('Start room applies the class preset', async () => {
      await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
      await startsRoom(this.modPage);
      await ensureProbe(this.modPage);
      // The room opens only once the mode is recorded, so this read is settled.
      expect(await readRoomSettings(this.modPage), 'should apply the class preset once the room starts').toEqual(
        CLASS_APPLIED,
      );
      expect(applied, 'should apply the class mode in one request').toHaveLength(1);
      expect(applied[0], 'should not send the guest policy the moderator left as it was').not.toHaveProperty(
        'guestPolicy',
      );
    });

    await test.step('A viewer who joins later gets the applied settings', async () => {
      await this.initJoinedViewer();
      expect(
        await readRoomSettings(this.userPage),
        'should show a viewer who joins later the settings the class preset applied',
      ).toEqual(CLASS_APPLIED);
      await expect(async () => {
        expect(
          await readWhiteboardWriteAccess(this.userPage),
          'should let a viewer who joins later write on the whiteboard',
        ).toBe(true);
      }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
      // The room is created without the lock on join, so a lock on the viewer shows the applied one reached them.
      await expect(async () => {
        expect(
          await readLocked(this.userPage),
          'should lock a viewer who joins later under the lock on join the class preset applied',
        ).toBe(true);
      }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
    });

    await test.step('A reload does not apply the mode again', async () => {
      expect((await setMuted(this.modPage, false)).errors, 'should accept the change made by hand').toEqual([]);
      await expect(async () => {
        expect((await readRoomSettings(this.modPage)).muteOnStart, 'should show the change made by hand').toBe(false);
      }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });

      await reloadsIntoRoom(this.modPage);
      await ensureProbe(this.modPage);
      // The room renders only once a pick is applied, and a room that has a mode
      // offers none, so the read is settled once the room is up again.
      expect(
        await readRoomSettings(this.modPage),
        'should keep the change made by hand after a reload, without applying the mode again',
      ).toEqual({ ...CLASS_APPLIED, muteOnStart: false });
    });
  }

  // The switch the moderator edited wins over the preset it was set from. The guest
  // policy the moderator edits is sent with the pick: the modes do not assert one.
  async appliesEditsOverPreset(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'class', `${CLASS_CREATE_PARAMETER}&multiUserWhiteboardEnabled=true`, options);
    await this.modPage.hasElement(
      e.preFlightRoomModeWhiteboard,
      'should show the whiteboard switch of the picked mode',
    );
    await this.modPage.page.locator(e.preFlightRoomModeWhiteboard).uncheck();
    await pickOption(this.modPage, e.preFlightRoomModeGuestPolicy, 'ASK_MODERATOR');
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    const settings = await readRoomSettings(this.modPage);
    expect(settings, 'should apply the whiteboard switch as edited instead of the class preset').toEqual({
      ...CLASS_APPLIED,
      multiUserWhiteboardEnabled: false,
      guestPolicy: 'ASK_MODERATOR',
    });
    expect(settings.guestPolicy, 'should apply the guest policy the moderator edited').toBe('ASK_MODERATOR');
  }

  // The room has no public chat to unlock, so the class preset leaves its lock as created.
  async leavesPublicChatLockedWithoutChat(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'class', `${CLASS_CREATE_PARAMETER}&disabledFeatures=chat`, options);
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    expect(
      await readRoomSettings(this.modPage),
      'should leave the public chat lock as created in a room without chat',
    ).toEqual({ ...CLASS_APPLIED, disablePublicChat: true });
  }

  // With lock settings disabled the room is created with every lock off, and the server ignores lock
  // changes. The summaries leave the locks out, and no mode sends them.
  async leavesLockSettingsOutWhenDisabled(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const applied: ApplyRoomModeSettings[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, ({ server, message }) => {
      applied.push(applyVariablesOf(message).settings);
      server.send(message);
    });
    const lockSettingsSent = () => applied.filter((settings) => 'lockSettings' in settings).length;

    await this.picksMode(page, 'class', `${CLASS_CREATE_PARAMETER}&disabledFeatures=lockSettings`, options);
    await this.modPage.hasElement(e.preFlightRoomModeJoinMuted, 'should list the settings the class mode applies');
    await this.modPage.wasRemoved(e.preFlightRoomModePublicChat, 'should leave public chat out of the summary');
    await this.modPage.wasRemoved(
      e.preFlightRoomModePresenterPolicy,
      'should leave the presenter policy out of the summary',
    );
    await this.modPage.wasRemoved(
      e.preFlightRoomModeAutomaticLockOnJoin,
      'should leave the locks on join out of the summary',
    );

    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    expect(await readRoomSettings(this.modPage), 'should apply the class preset without its locks').toEqual({
      ...CLASS_APPLIED,
      lockOnJoin: false,
    });
    expect(applied, 'should apply the class mode').toHaveLength(1);
    expect(lockSettingsSent(), 'should not send lock settings the room ignores').toBe(0);

    await switchToMeeting(this.modPage);
    expect(await readRoomSettings(this.modPage), 'should apply the meeting preset without its locks').toEqual({
      ...MEETING_APPLIED,
      presenterPolicy: 'requireApproval',
      lockOnJoin: false,
    });
    expect(applied, 'should apply the meeting mode from the tab').toHaveLength(2);
    expect(lockSettingsSent(), 'should not send lock settings from the tab either').toBe(0);

    await openRoomModeTab(this.modPage);
    await this.modPage.waitAndClick(e.settingsRoomModeEditMeeting);
    await this.modPage.hasElement(e.settingsRoomModeWhiteboard, 'should list the settings the meeting mode applies');
    await this.modPage.wasRemoved(e.settingsRoomModePublicChat, "should leave public chat out of the tab's summary");
    await this.modPage.wasRemoved(
      e.settingsRoomModePresenterPolicy,
      "should leave the presenter policy out of the tab's summary",
    );
    await this.modPage.wasRemoved(
      e.settingsRoomModeAutomaticLockOnJoin,
      "should leave the locks on join out of the tab's summary",
    );
  }

  async appliesMeetingPreset(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'meeting', MEETING_CREATE_PARAMETER, options);
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    expect(await readRoomSettings(this.modPage), 'should apply the meeting preset once the room starts').toEqual(
      MEETING_APPLIED,
    );
  }

  // The mode and its settings go in one request. Held back, nothing of the mode shows and the
  // pre-flight stays up. Released, every setting lands with the mode and the room opens.
  async holdsRoomUntilModeApplied(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const held: RoutedOperation[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, (operation) => {
      held.push(operation);
    });

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await ensureProbe(this.modPage);
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    // The apply is sent only once the join is confirmed.
    await expect
      .poll(() => held.length, {
        message: 'should hold the apply back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);

    await test.step('Nothing lands and the pre-flight stays up while the apply is held', async () => {
      await this.modPage.page.waitForTimeout(ROOM_MODE_HOLD_TIME);
      await this.modPage.hasElement(
        e.preFlightRoomModePanel,
        'should keep the room mode panel up until the mode is applied',
      );
      expect(
        await this.modPage.checkElement(e.layoutContainer),
        'should not open the room before the mode is applied',
      ).toBeFalsy();
      expect(
        await sampleRoomSettings(this.modPage),
        'should apply nothing of the class mode while its request is held',
      ).toEqual(CLASS_ROOM_AS_CREATED);
    });

    await test.step('The mode and its settings land together once released', async () => {
      held.splice(0).forEach(({ server, message }) => server.send(message));
      await expectRoomMode(this.modPage, 'class', 'should record the class mode once the request is released');
      await this.modPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
      await this.modPage.wasRemoved(e.preFlight, 'should remove the pre-flight screen once the mode is applied');
      expect(
        await readRoomSettings(this.modPage),
        'should open the room with the class settings and no recording started',
      ).toEqual(CLASS_APPLIED);
    });
  }

  // The apply is refused: the room still opens, with no mode and nothing of it applied.
  async opensRoomWhenApplyFails(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    let refused = 0;
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, ({ id, client }) => {
      refused += 1;
      client.send(JSON.stringify({ id, type: 'next', payload: { errors: [{ message: 'forced' }] } }));
      client.send(JSON.stringify({ id, type: 'complete' }));
    });

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await this.modPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.modPage.wasRemoved(e.preFlight, 'should remove the pre-flight screen when the apply fails');
    await ensureProbe(this.modPage);

    expect(refused, 'should have refused the apply').toBeGreaterThan(0);
    // The room opens only once the applier stops.
    await expectRoomMode(this.modPage, '', 'should leave the room mode unset when the apply fails');
    expect(await readRoomSettings(this.modPage), 'should apply nothing of a refused apply').toEqual(
      CLASS_ROOM_AS_CREATED,
    );
  }

  // The apply reaches the server, but its answer comes back as an error: the room opens, the
  // mode lands whole, and the log does not call it a failure.
  async landsWhenAnsweredWithError(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, answerWithErrorAfterSending);
    const logs = recordConsole(page);

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await this.modPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage);
    await expectRoomMode(this.modPage, 'class', 'should record the class mode the server took');
    expect(await readRoomSettings(this.modPage), 'should apply the class preset').toEqual(CLASS_APPLIED);
    await expectUnconfirmed(
      logs,
      'Room mode sent after the join but not confirmed',
      'Room mode not applied after the join',
    );

    logs.length = 0;
    await openRoomModeTab(this.modPage);
    await this.modPage.waitAndClick(e.settingsRoomModeMeeting);
    await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
    await expectRoomMode(this.modPage, 'meeting', 'should record the meeting mode changed from the tab');
    await expectUnconfirmed(logs, 'Room mode sent from the settings but not confirmed', 'Room mode not changed');
  }

  // The apply is never answered: the room opens with no mode once the apply's deadline
  // passes, after the join.
  async opensRoomWhenApplyHangs(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const held: RoutedOperation[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, (operation) => {
      // Held and never released.
      held.push(operation);
    });

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await expect
      .poll(() => held.length, {
        message: 'should hold the apply back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    await this.modPage.waitForSelector(e.layoutContainer, ROOM_OPEN_AFTER_DEADLINE_TIME);
    await this.modPage.wasRemoved(
      e.preFlight,
      'should remove the pre-flight screen when the apply times out',
      ROOM_OPEN_AFTER_DEADLINE_TIME,
    );
    await ensureProbe(this.modPage);

    await expectRoomModeStable(this.modPage, '', 'should leave the room mode unset when the apply times out');
  }

  // The room opens with no mode once the deadline passes. An apply still on its way lands
  // whole or not at all: released late, the mode and every one of its settings land together.
  async landsWholeAfterDeadline(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const held: RoutedOperation[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, (operation) => {
      held.push(operation);
    });

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await expect
      .poll(() => held.length, {
        message: 'should hold the apply back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    await this.modPage.waitForSelector(e.layoutContainer, ROOM_OPEN_AFTER_DEADLINE_TIME);
    await ensureProbe(this.modPage);
    expect(await readRoomSettings(this.modPage), 'should open the room as created while the apply is held').toEqual(
      CLASS_ROOM_AS_CREATED,
    );

    held.splice(0).forEach(({ server, message }) => server.send(message));
    await expectRoomMode(this.modPage, 'class', 'should record the mode once the late apply lands');
    await expect(async () => {
      expect(await readRoomSettings(this.modPage), 'should land every class setting with the mode').toEqual(
        CLASS_APPLIED,
      );
    }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  // The pick goes away with its panel once another moderator sets the mode: joining
  // keeps that mode, and the settings of the pick are not applied over it.
  async keepsModeSetByAnotherModerator(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage2);

    expect(
      await setRoomMode(this.modPage2, 'meeting'),
      'should accept the room mode from the second moderator',
    ).toEqual({
      accepted: true,
      errors: [],
    });
    await this.modPage.wasRemoved(
      e.preFlightRoomModePanel,
      'should remove the room mode panel once the room has a mode',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    await expectRoomModeStable(this.modPage, 'meeting', 'should keep the mode the other moderator set');
    // The room was created with freeForAll and no class lock, so none of the pick's values reached it.
    expect(
      await readRoomSettings(this.modPage),
      'should keep the settings the room was created with, not the pick',
    ).toMatchObject({ presenterPolicy: 'freeForAll', lockOnJoin: false, webcamsOnlyForModerator: true });
  }

  // Another moderator is already in the room: the pick is not applied at all, so the room
  // keeps the change that moderator made by hand, opens with no mode, and tells the moderator.
  async keepsRoomRunningByAnotherModerator(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    // Created muted on start, so the hand change below is one the class preset would undo.
    // bbb-web refuses a repeated key, hence the replace.
    const createParameter = CLASS_CREATE_PARAMETER.replace('muteOnStart=false', 'muteOnStart=true');
    await this.picksMode(page, 'class', createParameter, options);
    await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage2);

    expect((await setMuted(this.modPage2, false)).errors, 'should accept the change made by hand').toEqual([]);
    await expect(async () => {
      expect((await readRoomSettings(this.modPage2)).muteOnStart, 'should show the change made by hand').toBe(false);
    }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await startsRoom(this.modPage);
    await this.modPage.hasText(
      e.toastContainer,
      'Another moderator is already in the room',
      'should say another moderator is already in the room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(
      this.modPage.page.locator(e.toastContainer, { hasText: 'Another moderator set the room mode first' }),
      'should not say another moderator set the room mode first',
    ).toHaveCount(0);
    await ensureProbe(this.modPage);
    // The applier skips before sending anything, and the room opens only after it.
    await expectRoomMode(this.modPage, '', 'should leave the room mode unset while another moderator is in');
    expect(
      await readRoomSettings(this.modPage),
      'should leave the room as created, with the change made by hand',
    ).toEqual(CLASS_ROOM_AS_CREATED);
  }

  // A moderator who closed the tab stays listed until they expire, but is no longer in the
  // room: the pick is applied. A viewer watches for the closed tab, so the start does not
  // race it.
  async appliesAfterModeratorClosedTab(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.initJoinedViewer();

    await this.modPage2.page.close();
    await expect(async () => {
      expect(
        await hasDisconnectedModerator(this.userPage),
        'should list the moderator who closed the tab as disconnected',
      ).toBe(true);
    }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await startsRoom(this.modPage);
    // Once expired, the moderator is no longer listed, and the code before the disconnected filter
    // would apply the pick too.
    expect(
      await hasDisconnectedModerator(this.userPage),
      'should still list the moderator who closed the tab when the room opens',
    ).toBe(true);
    await ensureProbe(this.modPage);
    await expectRoomModeStable(this.modPage, 'class', 'should apply the pick over a moderator who closed the tab');
    expect(await readRoomSettings(this.modPage), 'should apply the class preset').toEqual(CLASS_APPLIED);
    await expect(
      this.modPage.page.locator(e.toastContainer, { hasText: 'Another moderator is already in the room' }),
      'should not count the moderator who closed the tab as in the room',
    ).toHaveCount(0);
  }

  // The second moderator sets the mode while the first one's join is held, so the join lands on a
  // room that already has one. Without the join-time check, the running-room check would stop the
  // apply with its own notice. The notice tells which guard fired, and says "in use" for the
  // mode that was picked.
  async keepsModeSetDuringJoin(
    page: PlaywrightPage,
    options: InitExtraPageOptionsProps = {},
    otherMode: 'meeting' | 'class' = 'meeting',
    withEdits = false,
  ) {
    const held: RoutedOperation[] = [];
    await routeOperation(page, 'UserJoin', (operation) => {
      held.push(operation);
    });

    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    if (withEdits) await pickOption(this.modPage, e.preFlightRoomModeGuestPolicy, 'ASK_MODERATOR');
    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await expect
      .poll(() => held.length, {
        message: 'should hold the join request back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);

    await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage2);
    expect(
      await setRoomMode(this.modPage2, otherMode),
      'should accept the room mode from the second moderator',
    ).toEqual({
      accepted: true,
      errors: [],
    });

    held.splice(0).forEach(({ server, message }) => server.send(message));
    await this.modPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    const [notice, otherNotice] =
      otherMode === 'class' ? [MODE_IN_USE_NOTICE, MODE_SET_NOTICE] : [MODE_SET_NOTICE, MODE_IN_USE_NOTICE];
    await this.modPage.hasText(
      e.toastContainer,
      notice,
      'should say why the pick was not applied',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(
      this.modPage.page.locator(e.toastContainer, { hasText: otherNotice }),
      'should give only the notice for the mode set',
    ).toHaveCount(0);
    const handsOver = otherMode !== 'class' || withEdits;
    if (handsOver) {
      await this.modPage.hasElement(e.roomModeHandoffButton, 'should offer the pick to the room modes tab');
    }
    await expect(
      this.modPage.page.locator(e.toastContainer, { hasText: 'Another moderator is already in the room' }),
      'should not reach the running-room check',
    ).toHaveCount(0);
    await ensureProbe(this.modPage);
    await expectRoomModeStable(this.modPage, otherMode, 'should keep the mode set while the moderator joined');
    // roomModeHandoff decides the button. Checked after the stable sample, by when the settings
    // entry that takes the pick has mounted and an offered button would show.
    if (!handsOver) {
      await this.modPage.waitForSelector(e.settingsSidebarButton, ELEMENT_WAIT_LONGER_TIME);
      await expect(this.modPage.page.locator(e.roomModeHandoffButton), 'should hand nothing over').toHaveCount(0);
    }
    expect(
      await readRoomSettings(this.modPage),
      'should keep the settings the room was created with, not the pick',
    ).toMatchObject({
      presenterPolicy: 'freeForAll',
      lockOnJoin: false,
      webcamsOnlyForModerator: true,
      disablePublicChat: true,
      guestPolicy: 'ALWAYS_ACCEPT',
    });
    if (!withEdits) return;

    // The pick is already the room's mode, so only its edits leave a change to apply in the tab.
    await this.modPage.waitAndClick(e.roomModeHandoffButton);
    await this.modPage.hasElement(e.settingsRoomModePanel, 'should open the room modes tab');
    await expect(
      this.modPage.page.locator(e.settingsRoomModeChangeButton),
      'should keep the edits of the pick for the tab to apply',
    ).toBeEnabled();
    expect(
      (await readRoomSettings(this.modPage)).guestPolicy,
      'should not apply the edits before the change is clicked',
    ).toBe('ALWAYS_ACCEPT');
    await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
    await this.modPage.wasRemoved(e.settingsRoomModePanel, 'should close the settings once the change is sent');
    await expect(async () => {
      expect(
        await readRoomSettings(this.modPage),
        'should apply the class preset with the edited guest policy from the tab',
      ).toEqual({ ...CLASS_APPLIED, guestPolicy: 'ASK_MODERATOR' });
    }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  // A viewer already in the room gets one notice for the whole mode, and none for its settings.
  // The moderator who started the room gets none: notices are streamed live only, and their
  // room opens once the mode is in place.
  async noticesApplyOnce(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    await this.initJoinedViewer();
    await recordToasts(this.userPage);

    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    // Each setting the class mode changes sends a notice when set on its own.
    expect(await readRoomSettings(this.modPage), 'should apply the class preset').toEqual(CLASS_APPLIED);
    await expectOneRoomModeNotice(
      this.userPage,
      'Class',
      'should show a viewer in the room one notice for the class mode',
    );
  }

  // This moderator's apply is on its way when another moderator's claim lands first. The server
  // keeps the first claim and changes nothing for the second, and the pick is handed to the tab.
  async refusesLosingClaim(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const held: RoutedOperation[] = [];
    await routeOperation(page, APPLY_ROOM_MODE_OPERATION, (operation) => {
      held.push(operation);
    });
    await this.picksMode(page, 'class', CLASS_CREATE_PARAMETER, options);
    // Up on its own pre-flight before this moderator joins. A moderator still on the pre-flight
    // is not in the room, so this apply is not skipped for a running room.
    await this.initModPage2(this.context, NO_ROOM_MODE_PANEL_INIT_OPTIONS);
    await this.modPage2.hasElement(e.preFlight, 'should display the pre-flight', ELEMENT_WAIT_EXTRA_LONG_TIME);

    await this.modPage.waitAndClick(e.preFlightJoinButton);
    await expect
      .poll(() => held.length, {
        message: 'should hold the class apply back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    expect(applyVariablesOf(held[0].message).expectedRoomMode, 'should claim the room only while it has no mode').toBe(
      '',
    );

    // Released within ROOM_MODE_APPLY_TIMEOUT (15 s) of the join: only the second moderator's
    // join and one request sit in between.
    await this.modPage2.waitAndClick(e.preFlightJoinButton);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage2);
    const result = await applyRoomMode(this.modPage2, 'meeting', { muteOnStart: true }, '');
    expect(result.errors, 'should take the claim of the second moderator').toEqual([]);
    await expectRoomMode(this.modPage2, 'meeting', 'should apply the claim that lands first');
    // Past the deadline the room opens without the apply, and the refusal comes only as the
    // server's notice, which hands nothing over.
    await this.modPage.hasElement(
      e.preFlight,
      'should still be applying: the second join took longer than the 15 s apply deadline',
    );

    held.splice(0).forEach(({ server, message }) => server.send(message));
    await this.modPage.hasText(
      e.toastContainer,
      'Another moderator set the room mode first',
      'should tell the moderator whose claim lost',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.hasElement(e.roomModeHandoffButton, 'should offer the pick to the room modes tab');
    await ensureProbe(this.modPage);
    await expectRoomModeStable(this.modPage, 'meeting', 'should keep the mode of the claim that landed first');
    expect(
      await readRoomSettings(this.modPage),
      'should keep the settings of the claim that landed first, none of the class pick',
    ).toEqual({ ...CLASS_ROOM_AS_CREATED, roomMode: 'meeting', muteOnStart: true });
  }
}
