import { keyframes } from 'styled-components';

// The actions-bar microphone's speaking pulse, shared with the pre-flight
// microphone toggle. The ring is white unless the element sets
// --talking-pulse-color (e.g. on a light background).
export const talkingPulse = keyframes`
  0% {
    box-shadow: 0 0 0 0 var(--talking-pulse-color, white);
  }
  70% {
    box-shadow: 0 0 0 0.5625rem transparent;
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
`;

// The ring drawn instead of the pulse when animations are turned off.
export const TALKING_STATIC_RING = 'rgba(255, 255, 255, 0.5)';
