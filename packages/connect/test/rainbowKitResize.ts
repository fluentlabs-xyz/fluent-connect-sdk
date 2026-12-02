/**
 * Resolves once the timers RainbowKit 2.2.8's `useWindowSize` has set are done. The hook sets a
 * 500 ms one as it mounts, leaves it running when it unmounts, and reads `window` when it fires, so
 * a file that mounts RainbowKit's modal passes this to `afterAll`, while jsdom's window still
 * exists. Node runs timers of one delay in the order they were set, so this wait ends last. It needs
 * the real clock: RainbowKit offers no event to await and no way to cancel its timer.
 */
export function rainbowKitResizeSettled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 500));
}
