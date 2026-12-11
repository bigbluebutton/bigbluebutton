import { makeVar } from '@apollo/client';

export const optionsMenuAvailableVar = makeVar(true);

export const setOptionsMenuAvailable = (isAvailable: boolean) => {
  optionsMenuAvailableVar(isAvailable);
};
