// The portable starter bundles this private bridge with the main entry.
// Both paths share the same mounted roots and active dependency observer.
export { beforeMountClear, childReaders, Field as ControlField, releaseMount } from '@bingox/runtime-dom'
export {
  Reaction,
  currentReaction,
  canSelectChild,
  selectSource,
  hasOwner,
  draftValue,
  readsRaw,
  withDefaults,
} from '@bingox/reactivity'
export { deferMount } from '@bingox/scheduler'
