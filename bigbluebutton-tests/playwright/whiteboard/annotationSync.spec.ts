import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { getTldrawEditor } from './util';

// An edited shape is sent as the difference with its previous version. These tests edit
// shapes in the ways a difference can get wrong (an array that grows, keys that disappear,
// a shape deleted and restored) and expect everyone, and whoever joins later and so gets
// the shapes from the server, to end up with what the editing client shows.

type Shape = { id: string; type: string; x: number; y: number; props: Record<string, unknown> };
type ShapeEditor = {
  getCurrentPageShapes: () => Shape[];
  getShape: (id: string) => Shape;
  createShapes: (shapes: unknown[]) => void;
  updateShapes: (shapes: unknown[]) => void;
  deleteShapes: (ids: string[]) => void;
  mark: (id: string) => void;
  setCurrentTool: (id: string) => void;
  undo: () => void;
};

async function onEditor<A, R>(testPage: Page, run: (args: { editor: ShapeEditor; arg: A }) => R, arg: A): Promise<R> {
  const editor = await getTldrawEditor(testPage.page);
  try {
    return (await testPage.page.evaluate(run as never, { editor, arg } as never)) as R;
  } finally {
    await editor.dispose();
  }
}

async function shapesOn(testPage: Page): Promise<Shape[]> {
  const shapes = await onEditor(
    testPage,
    ({ editor }) =>
      editor
        .getCurrentPageShapes()
        .filter(({ id }) => !id.startsWith('shape:BG-'))
        .map(({ id, type, x, y, props }) => ({ id, type, x, y, props })),
    null,
  );
  return shapes.sort((a, b) => a.id.localeCompare(b.id));
}

async function expectSameShapes(editing: Page, others: Page[]) {
  const expected = await shapesOn(editing);
  for (const other of others) {
    await expect
      .poll(() => shapesOn(other), {
        message: `${other.username} should have the shapes of ${editing.username}`,
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual(expected);
  }
  return expected;
}

// The whiteboard sends changes once the select tool is idle and the pointer moves again.
async function letChangesOut(testPage: Page) {
  const box = await testPage.getElementBoundingBox(e.whiteboard);
  if (!box) throw new Error('whiteboard bounding box not available');
  await testPage.page.mouse.move(box.x + 5, box.y + 5);
  await testPage.page.mouse.move(box.x + 9, box.y + 9);
}

test.describe.parallel('Annotation sync', { tag: '@ci' }, () => {
  let users: MultiUsers;

  test.beforeEach(async ({ browser, context, page }, testInfo) => {
    users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    await users.initUserPage(context, { testInfo });
    await users.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
  });

  async function expectEveryoneHasShapesOfPresenter(context: Parameters<MultiUsers['initUserPage2']>[0]) {
    await expectSameShapes(users.modPage, [users.userPage]);
    await users.initUserPage2(context);
    await users.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    return expectSameShapes(users.modPage, [users.userPage, users.userPage2]);
  }

  test('A stroke extended with shift-click is the same for everyone', async ({ context }) => {
    const { modPage, userPage } = users;
    const box = await modPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    const at = (x: number, y: number) => [box.x + x * box.width, box.y + y * box.height] as const;

    await modPage.waitAndClick(e.wbPencilShape);
    await modPage.page.mouse.move(...at(0.3, 0.3));
    await modPage.page.mouse.down();
    await modPage.page.mouse.move(...at(0.45, 0.4), { steps: 15 });
    await modPage.page.mouse.up();
    await expect.poll(async () => (await shapesOn(userPage)).length).toBe(1);

    for (const [x, y] of [
      [0.6, 0.3],
      [0.7, 0.5],
    ]) {
      await modPage.page.keyboard.down('Shift');
      await modPage.page.mouse.move(...at(x, y));
      await modPage.page.mouse.down();
      await modPage.page.mouse.up();
      await modPage.page.keyboard.up('Shift');
      await modPage.page.waitForTimeout(600);
    }

    const shapes = await expectEveryoneHasShapesOfPresenter(context);
    expect(shapes, 'should extend the stroke, not add another').toHaveLength(1);
    expect(shapes[0].props.segments, 'should have a segment per click').toHaveLength(3);
  });

  test('An arrow end is bound, unbound and bound again for everyone', async ({ context }) => {
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.wbSelectTool);
    const point = { type: 'point', x: 200, y: 20 };
    const binding = {
      type: 'binding',
      boundShapeId: 'shape:sync-box',
      normalizedAnchor: { x: 0.5, y: 0.5 },
      isExact: false,
      isPrecise: true,
    };
    await onEditor(
      modPage,
      ({ editor, arg }) =>
        editor.createShapes([
          { id: 'shape:sync-box', type: 'geo', x: 500, y: 200, props: { w: 100, h: 100 } },
          {
            id: 'shape:sync-arrow',
            type: 'arrow',
            x: 200,
            y: 200,
            props: { start: { type: 'point', x: 0, y: 0 }, end: arg },
          },
        ]),
      binding,
    );
    await letChangesOut(modPage);
    await expectSameShapes(modPage, [userPage]);

    for (const end of [point, binding, point]) {
      await onEditor(
        modPage,
        ({ editor, arg }) => editor.updateShapes([{ id: 'shape:sync-arrow', type: 'arrow', props: { end: arg } }]),
        end,
      );
      await letChangesOut(modPage);
      const shapes = await expectSameShapes(modPage, [userPage]);
      expect(shapes.find(({ type }) => type === 'arrow')?.props.end).toEqual(end);
    }
    await expectEveryoneHasShapesOfPresenter(context);
  });

  test('A deleted shape restored by undo is whole for everyone', async ({ context }) => {
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.wbSelectTool);
    await onEditor(
      modPage,
      ({ editor }) =>
        editor.createShapes([
          { id: 'shape:sync-note', type: 'geo', x: 300, y: 200, props: { w: 90, h: 60, text: 'one' } },
        ]),
      null,
    );
    await letChangesOut(modPage);
    await expectSameShapes(modPage, [userPage]);

    await onEditor(
      modPage,
      ({ editor }) => {
        editor.mark('delete');
        editor.deleteShapes(['shape:sync-note']);
      },
      null,
    );
    await expect.poll(async () => (await shapesOn(userPage)).length).toBe(0);
    await onEditor(modPage, ({ editor }) => editor.undo(), null);
    await letChangesOut(modPage);
    const shapes = await expectEveryoneHasShapesOfPresenter(context);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].props.text).toBe('one');
  });

  test("Moving a shape keeps another user's change that arrived while the browser was busy", async () => {
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await userPage.waitForSelector(e.wbSelectTool, ELEMENT_WAIT_LONGER_TIME);
    // Not by clicking: the notifications cover the button.
    for (const testPage of [userPage, modPage]) {
      await onEditor(testPage, ({ editor }) => editor.setCurrentTool('select'), null);
    }
    await onEditor(
      userPage,
      ({ editor }) =>
        editor.createShapes([
          { id: 'shape:sync-moved', type: 'geo', x: 200, y: 200, props: { w: 100, h: 100, color: 'black' } },
          { id: 'shape:sync-other', type: 'geo', x: 500, y: 200, props: { w: 100, h: 100, color: 'black' } },
        ]),
      null,
    );
    await letChangesOut(userPage);
    await expectSameShapes(userPage, [modPage]);

    // Both changes reach the presenter, in separate messages, before their client can render.
    const busy = modPage.page.evaluate(() => {
      const end = performance.now() + 6000;
      while (performance.now() < end);
    });
    for (const id of ['shape:sync-moved', 'shape:sync-other']) {
      await onEditor(
        userPage,
        ({ editor, arg }) => editor.updateShapes([{ id: arg, type: 'geo', props: { color: 'red' } }]),
        id,
      );
      await letChangesOut(userPage);
      await userPage.page.waitForTimeout(1500);
    }
    await busy;
    const colorOn = async (testPage: Page, id: string) =>
      (await shapesOn(testPage)).find((shape) => shape.id === id)?.props.color;
    await expect.poll(() => colorOn(modPage, 'shape:sync-other'), { timeout: ELEMENT_WAIT_LONGER_TIME }).toBe('red');

    await onEditor(
      modPage,
      ({ editor }) => editor.updateShapes([{ id: 'shape:sync-moved', type: 'geo', x: 240 }]),
      null,
    );
    await letChangesOut(modPage);
    await expect
      .poll(async () => (await shapesOn(userPage)).find(({ id }) => id === 'shape:sync-moved')?.x, {
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBe(240);
    expect(await colorOn(userPage, 'shape:sync-moved'), 'should keep the colour the attendee chose').toBe('red');
    await expectSameShapes(userPage, [modPage]);
  });

  test('Moving a stroke does not send its points again', async () => {
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.wbSelectTool);
    await onEditor(
      modPage,
      ({ editor }) => {
        const points = Array.from({ length: 2000 }, (_, i) => ({
          x: i / 4,
          y: 50 + Math.round(50 * Math.sin(i / 40)),
          z: 0.5,
        }));
        editor.createShapes([
          {
            id: 'shape:sync-long',
            type: 'draw',
            x: 200,
            y: 300,
            props: { segments: [{ type: 'free', points }], isComplete: true },
          },
        ]);
      },
      null,
    );
    await letChangesOut(modPage);
    await expectSameShapes(modPage, [userPage]);

    const sent: string[] = [];
    // The connection is open already, so its frames are read through the client's own socket.
    await modPage.page.exposeFunction('recordSentFrame', (frame: string) => sent.push(frame));
    await modPage.page.evaluate(() => {
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function record(data) {
        if (String(data).includes('presAnnotationSubmit')) {
          (window as unknown as { recordSentFrame: (frame: string) => void }).recordSentFrame(String(data));
        }
        return send.call(this, data);
      };
    });
    await onEditor(
      modPage,
      ({ editor }) => editor.updateShapes([{ id: 'shape:sync-long', type: 'draw', x: 240 }]),
      null,
    );
    await letChangesOut(modPage);
    await expectSameShapes(modPage, [userPage]);
    expect(sent.length, 'should send the move').toBeGreaterThan(0);
    expect(sent.join('').length, 'should send only what moved').toBeLessThan(2000);
  });
});
