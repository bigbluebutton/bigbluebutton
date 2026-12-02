// The browser gate in index.html sets bbbBoot only for supported browsers
declare const BBB_SAFARI_ENTRY: string | null;

const boot = (window as Window & { bbbBoot?: string }).bbbBoot;

if (boot === 'safari' && BBB_SAFARI_ENTRY) {
  import(/* @vite-ignore */ BBB_SAFARI_ENTRY);
} else if (boot) {
  import('./main');
}
