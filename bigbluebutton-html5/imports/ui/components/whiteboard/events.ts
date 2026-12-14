// Fired on window by the whiteboard, for what animates around it (services/motion).

// A mounted whiteboard shows its slide decoded and fitted.
export const WHITEBOARD_READY_EVENT = 'bbb-whiteboard-ready';
// Right before the visible page changes, with { from, to } page numbers.
export const WHITEBOARD_PAGE_SWAP_EVENT = 'bbb-whiteboard-page-swap';
// The slide is refitted to a resized presentation area.
export const WHITEBOARD_FITTED_EVENT = 'bbb-whiteboard-fitted';
