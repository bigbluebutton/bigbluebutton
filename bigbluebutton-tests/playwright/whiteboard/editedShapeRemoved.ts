import { BrowserContext, expect, TestInfo } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { WHITEBOARD_SOCKET_PATH } from '../excalidraw-whiteboard/sync';
import { MultiUsers } from '../user/multiusers';

export class EditedShapeRemoved extends MultiUsers {
  viewerPageErrors: string[] = [];

  viewerSubmitDelayMs = 0;

  // Joins the viewer through a proxy of its whiteboard socket that holds its commits
  // back for `viewerSubmitDelayMs`, as on a slow connection: the viewer's new
  // element then exists locally before the server has it.
  async initUserPageWithSlowSubmits(context: BrowserContext, testInfo: TestInfo, submitDelayMs: number) {
    this.viewerSubmitDelayMs = submitDelayMs;
    const page = await context.newPage();
    await page.routeWebSocket(
      (url) => url.pathname === WHITEBOARD_SOCKET_PATH,
      (pageSide) => {
        const serverSide = pageSide.connectToServer();
        serverSide.onMessage((message) => pageSide.send(message));
        pageSide.onClose((code, reason) => serverSide.close({ code, reason }));
        serverSide.onClose((code, reason) => pageSide.close({ code, reason }));
        pageSide.onMessage((message) => {
          const text = typeof message === 'string' ? message : message.toString('utf8');
          if (text.includes('"t":"commit"')) {
            setTimeout(() => {
              try {
                serverSide.send(message);
              } catch {
                // the socket closed while the message was held
              }
            }, this.viewerSubmitDelayMs);
            return;
          }
          serverSide.send(message);
        });
      },
    );
    this.userPage = new Page(this.browser, page, testInfo);
    await this.userPage.init(false, { fullName: 'Attendee', meetingId: this.modPage.meetingId, testInfo });
  }

  private async prepare() {
    this.userPage.page.on('pageerror', (err) => this.viewerPageErrors.push(err.message));
    await this.modPage.hasElement(
      e.whiteboard,
      'should display the whiteboard for the presenter',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(e.whiteboard, 'should display the whiteboard for the viewer');
  }

  // Leaves the viewer in the middle of editing a new text element.
  private async viewerStartsTyping() {
    await this.userPage.waitAndClick(e.wbTextShape);
    const wbBox = await this.userPage.getElementBoundingBox(e.whiteboard);
    if (!wbBox) throw new Error('whiteboard boundingBox is null');
    await this.userPage.page.mouse.click(wbBox.x + 0.4 * wbBox.width, wbBox.y + 0.4 * wbBox.height);
    await this.userPage.page.keyboard.type('Hello');
    await this.userPage.hasElement(e.wbTextTrue, 'viewer should have a text shape with content');
    await this.userPage.hasElement(e.wbEditingTextArea, 'viewer should be editing the text shape');
  }

  // The viewer's next pointer-downs on the canvas are where a dangling edit throws
  // "Expected an editing shape!" and the error boundary replaces the client.
  private async viewerKeepsWorking() {
    const wbBox = await this.userPage.getElementBoundingBox(e.whiteboard);
    if (!wbBox) throw new Error('whiteboard boundingBox is null');
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.4, 0.4],
    ]) {
      await this.userPage.page.mouse.click(wbBox.x + fx * wbBox.width, wbBox.y + fy * wbBox.height);
      await this.userPage.page.waitForTimeout(500);
    }
    const editingShapeErrors = this.viewerPageErrors.filter((m) => /Expected an editing shape/i.test(m));
    expect(
      editingShapeErrors,
      `viewer must not throw "Expected an editing shape!" (got: ${editingShapeErrors.join(' | ')})`,
    ).toHaveLength(0);
    await this.userPage.hasElement(e.whiteboard, 'whiteboard should still be mounted on the viewer');
  }

  async presenterDeletesTextBeingEdited() {
    await this.prepare();
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.viewerStartsTyping();
    await this.modPage.hasElement(e.wbTextTrue, 'presenter should see the text the viewer is typing');
    // A new text reaches the server when its first edit ends (others only see a preview of it
    // meanwhile), so the viewer finishes it and edits it again: Escape leaves the text
    // selected and Enter opens it.
    await this.userPage.press('Escape');
    await this.userPage.wasRemoved(e.wbEditingTextArea, 'viewer should have finished the text');
    await this.modPage.hasElement(e.wbTextTrue, 'presenter should have the text the viewer finished');
    await this.userPage.press('Enter');
    await this.userPage.hasElement(e.wbEditingTextArea, 'viewer should be editing the text again');
    await this.userPage.page.keyboard.type(' again');

    await this.modPage.waitAndClick(e.wbSelectTool);
    // Keyboard shortcuts reach the whiteboard only once its canvas has the focus.
    const wbBox = await this.modPage.getElementBoundingBox(e.whiteboard);
    if (!wbBox) throw new Error('whiteboard boundingBox is null');
    await this.modPage.page.mouse.click(wbBox.x + 0.1 * wbBox.width, wbBox.y + 0.15 * wbBox.height);
    await this.modPage.press('ControlOrMeta+a');
    await this.modPage.press('Delete');
    await this.modPage.wasRemoved(e.wbTextTrue, 'presenter should have deleted the text');
    await this.userPage.wasRemoved(e.wbTextTrue, 'the deletion should reach the viewer');

    await this.viewerKeepsWorking();
  }

  async newTextSurvivesAccessGrant() {
    await this.prepare();
    // The viewer starts typing right after the grant, before the client's sync of the
    // page annotations (750 ms after an access change) has run.
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.viewerStartsTyping();
    await this.userPage.page.waitForTimeout(this.viewerSubmitDelayMs + 1000);

    // The held submit lands eventually and the server's copy comes back, so the text
    // being visible is not enough: the edit itself must have survived the sync.
    await this.userPage.hasElement(e.wbEditingTextArea, 'the viewer should still be editing the new text');
    await this.userPage.hasElement(e.wbTextTrue, "the viewer's new text should still be there");
    await this.modPage.hasElement(e.wbTextTrue, "presenter should receive the viewer's text");
    await this.viewerKeepsWorking();
  }
}
