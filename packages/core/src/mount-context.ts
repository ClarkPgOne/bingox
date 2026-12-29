// The portable starter bundles this private bridge with the main entry.
// Both paths share the same mounted roots and active dependency observer.
export { beforeMountClear, childReaders, releaseMount } from '@bingox/runtime-dom'
export {
  Reaction,
  canSelectChild,
  selectSource,
  hasOwner,
  draftValue,
  withDefaults,
} from '@bingox/reactivity'
export { deferMount } from '@bingox/scheduler'
