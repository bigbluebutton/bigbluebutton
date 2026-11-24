import React from 'react';
import { BbbToolId } from '../tools';

// Line icons of the whiteboard toolbar, 24x24, drawn with the current text color.
const PATHS: Record<BbbToolId | 'styles' | 'actions' | 'delete' | 'more' | 'moreVertical', React.ReactNode> = {
  select: <path d="M6 3l12 9-5 1 3 6-2 1-3-6-4 4z" />,
  hand: <path d="M8 12V6a1.5 1.5 0 013 0v5m0-6a1.5 1.5 0 013 0v6m0-5a1.5 1.5 0 013 0v7c0 4-2.5 7-6 7-3 0-4.5-1.5-6-4l-2-3a1.5 1.5 0 012.5-1.5L8 15" />,
  draw: <path d="M4 20c4-1 5-4 8-8l5-5 2 2-5 5c-4 3-7 4-8 8M15 6l3 3" />,
  highlight: <path d="M5 21h14M8 16l9-9 3 3-9 9H8zM14 10l3 3" />,
  eraser: <path d="M8 20h12M4 15l9-9 6 6-7 8H9zM9 10l6 6" />,
  rectangle: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  diamond: <path d="M12 3l9 9-9 9-9-9z" />,
  triangle: <path d="M12 4l9 16H3z" />,
  line: <path d="M5 19L19 5" />,
  arrow: <path d="M5 19L19 5M10 5h9v9" />,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  note: <path d="M5 4h14v10l-6 6H5zM13 20v-6h6" />,
  frame: <path d="M7 3v18M17 3v18M3 7h18M3 17h18" />,
  laser: <path d="M4 20l7-7M13 11a3 3 0 104-4 3 3 0 00-4 4zM18 4l1-1M20 8h1M16 2v1" />,
  styles: <path d="M12 3a9 9 0 100 18c1 0 2-1 1-2-1-2 0-3 2-3h2a4 4 0 004-4c0-5-4-9-9-9zM7.5 11.5h.01M10 7.5h.01M15 7.5h.01" />,
  actions: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  delete: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  // Chevron towards the side the "more tools" menu opens on.
  more: <path d="M6 15l6-6 6 6" />,
  moreVertical: <path d="M15 6l-6 6 6 6" />,
};

const ToolIcon: React.FC<{ name: keyof typeof PATHS }> = ({ name }) => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {PATHS[name]}
  </svg>
);

export default ToolIcon;
