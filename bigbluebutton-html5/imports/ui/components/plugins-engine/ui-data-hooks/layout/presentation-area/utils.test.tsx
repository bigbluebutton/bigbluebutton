import {
  afterEach, beforeEach, describe, expect, it,
} from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { LayoutPresentationAreaUiDataNames, UiLayouts } from 'bigbluebutton-html-plugin-sdk';
import { UI_DATA_LISTENER_SUBSCRIBED } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/hooks/consts';
import { UI_DATA_GETTER_SUBSCRIBED } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/getters/consts';
import useUpdatePresentationAreaContentForPlugin from './utils';
import { ACTIONS, PRESENTATION_AREA } from '/imports/ui/components/layout/enums';
import { Layout } from '/imports/ui/components/layout/layoutTypes';

// The CURRENT_ELEMENT ui-data the plugins get: emitted when the pile's content changes, and
// answered with the current pile to a new listener and to the SDK's getter request.

const CURRENT = LayoutPresentationAreaUiDataNames.CURRENT_ELEMENT;
type Pile = Layout['presentationAreaContentActions'];

const item = (content: string, open = true, genericContentId?: string) => ({
  type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
  value: { content, open, genericContentId },
});

const stateWith = (pile: Pile) => ({ presentationAreaContentActions: pile } as unknown as Layout);

describe('presentation-area CURRENT_ELEMENT ui-data', () => {
  let events: unknown[];
  const record = (e: Event) => events.push((e as CustomEvent).detail);

  beforeEach(() => {
    events = [];
    window.addEventListener(CURRENT, record);
  });

  afterEach(() => window.removeEventListener(CURRENT, record));

  it('emits the mapped pile on mount', () => {
    const pile = [item(PRESENTATION_AREA.WHITEBOARD_OPEN)] as unknown as Pile;
    const state = stateWith(pile);
    renderHook(() => useUpdatePresentationAreaContentForPlugin(state));
    expect(events.at(-1)).toEqual([
      { isOpen: true, currentElement: UiLayouts.WHITEBOARD, genericContentId: undefined },
    ]);
  });

  it('maps every content type', () => {
    const pile = [
      item(PRESENTATION_AREA.WHITEBOARD_OPEN),
      item(PRESENTATION_AREA.GENERIC_CONTENT, true, 'g1'),
      item(PRESENTATION_AREA.PINNED_NOTES),
      item(PRESENTATION_AREA.EXTERNAL_VIDEO),
      item(PRESENTATION_AREA.SCREEN_SHARE, false),
    ] as unknown as Pile;
    const state = stateWith(pile);
    renderHook(() => useUpdatePresentationAreaContentForPlugin(state));
    expect(events.at(-1)).toEqual([
      { isOpen: true, currentElement: UiLayouts.WHITEBOARD, genericContentId: undefined },
      { isOpen: true, currentElement: UiLayouts.GENERIC_CONTENT, genericContentId: 'g1' },
      { isOpen: true, currentElement: UiLayouts.PINNED_SHARED_NOTES, genericContentId: undefined },
      { isOpen: true, currentElement: UiLayouts.EXTERNAL_VIDEO, genericContentId: undefined },
      { isOpen: false, currentElement: UiLayouts.SCREEN_SHARE, genericContentId: undefined },
    ]);
  });

  it('emits again only when the content of the pile changes', () => {
    const { rerender } = renderHook(({ s }) => useUpdatePresentationAreaContentForPlugin(s), {
      initialProps: { s: stateWith([item(PRESENTATION_AREA.WHITEBOARD_OPEN)] as unknown as Pile) },
    });
    const before = events.length;
    // a new pile with the same content
    rerender({ s: stateWith([item(PRESENTATION_AREA.WHITEBOARD_OPEN)] as unknown as Pile) });
    expect(events.length).toBe(before);
    rerender({
      s: stateWith([
        item(PRESENTATION_AREA.WHITEBOARD_OPEN), item(PRESENTATION_AREA.SCREEN_SHARE),
      ] as unknown as Pile),
    });
    expect(events.length).toBe(before + 1);
  });

  it.each([
    ['a listener subscription', UI_DATA_LISTENER_SUBSCRIBED],
    ['the getter request that getUiData() sends', UI_DATA_GETTER_SUBSCRIBED],
  ])('answers %s with the current pile after the pile is replaced', (_label, prefix) => {
    const { rerender } = renderHook(({ s }) => useUpdatePresentationAreaContentForPlugin(s), {
      initialProps: { s: stateWith([item(PRESENTATION_AREA.WHITEBOARD_OPEN)] as unknown as Pile) },
    });
    rerender({
      s: stateWith([
        item(PRESENTATION_AREA.WHITEBOARD_OPEN), item(PRESENTATION_AREA.SCREEN_SHARE),
      ] as unknown as Pile),
    });
    events = [];
    act(() => {
      window.dispatchEvent(new CustomEvent(`${prefix}-${CURRENT}`));
    });
    expect(events).toHaveLength(1);
    expect((events[0] as { currentElement: string }[]).map((e) => e.currentElement))
      .toEqual([UiLayouts.WHITEBOARD, UiLayouts.SCREEN_SHARE]);
  });
});
