const TITLE_WITH_VIEW = 3;

const getTitleData = () => {
  const title = document.getElementsByTagName('title')[0];
  return { title, data: title?.text?.split(' - ') };
};

export const registerTitleView = (v: string) => {
  const { title, data } = getTitleData();
  if (data) {
    if (data.length < TITLE_WITH_VIEW) data.push(`${v}`);
    else data.splice(TITLE_WITH_VIEW - 1, TITLE_WITH_VIEW, v);
  }
  if (title && data) title.text = data.join(' - ');
};

export const unregisterTitleView = () => {
  const { title, data } = getTitleData();
  if (data && data.length === TITLE_WITH_VIEW) {
    data.splice(TITLE_WITH_VIEW - 1, TITLE_WITH_VIEW, 'Default');
  }
  if (title && data) title.text = data.join(' - ');
};

export const convertRemToPixels = (rem: number): number => {
  return rem * parseFloat(getComputedStyle(document.documentElement).fontSize);
};

export default {
  registerTitleView,
  unregisterTitleView,
  convertRemToPixels,
};
