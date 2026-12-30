import type { Child } from './index.js'

type Handler<E extends Element, T extends Event> = (event: T & { currentTarget: E }) => void
// Keep 1.8 click handlers callable with MouseEvent. Some DOM libraries
// narrow click to PointerEvent but expose pointerrawupdate as just Event.
type EventMap = Omit<GlobalEventHandlersEventMap, 'click' | 'pointerrawupdate'> & {
  click: MouseEvent
  pointerrawupdate: PointerEvent
}

// The DOM renderer lowercases the entire name after "on". Allow the
// customary JSX word boundaries in addition to the literal DOM spelling.
type EventName =
  | Capitalize<keyof EventMap & string>
  | `Pointer${'Down' | 'Up' | 'Move' | 'Enter' | 'Leave' | 'Over' | 'Out' | 'Cancel' | 'RawUpdate'}`
  | `${'Got' | 'Lost'}PointerCapture`
  | `Animation${'Start' | 'End' | 'Iteration' | 'Cancel'}`
  | `Transition${'Run' | 'Start' | 'End' | 'Cancel'}`
  | `Mouse${'Down' | 'Up' | 'Move' | 'Enter' | 'Leave' | 'Over' | 'Out'}`
  | `Touch${'Start' | 'End' | 'Move' | 'Cancel'}`
  | `Key${'Down' | 'Up' | 'Press'}`
  | `Composition${'Start' | 'End' | 'Update'}`
  | `Drag${'Start' | 'End' | 'Enter' | 'Leave' | 'Over'}`
  | `Before${'Input' | 'Match' | 'Toggle'}`
  | `Context${'Menu' | 'Lost' | 'Restored'}`
  | `Focus${'In' | 'Out'}`
  | 'AuxClick'
  | 'DblClick'
  | 'FormData'
  | 'ScrollEnd'
  | 'SelectionChange'
  | 'SelectStart'
  | 'SlotChange'
  | 'SecurityPolicyViolation'
  | 'CanPlay'
  | 'CanPlayThrough'
  | 'CueChange'
  | 'DurationChange'
  | 'LoadedData'
  | 'LoadedMetadata'
  | 'LoadStart'
  | 'RateChange'
  | 'TimeUpdate'
  | 'VolumeChange'

type Events<E extends Element> = {
  [Name in EventName as Lowercase<Name> extends keyof EventMap ? `on${Name}` : never]?: Handler<
    E,
    EventMap[Lowercase<Name> & keyof EventMap]
  >
}

export type DOMAttributes<E extends Element> = Events<E> & {
  children?: Child
  class?: string | null
  className?: string | null
  style?:
    | string
    | null
    | Partial<CSSStyleDeclaration>
    | Record<string, string | number | null | undefined>
  ref?: (el: E) => void
  'bind:value'?: string | number
  'bind:checked'?: boolean
  'bind:money'?: E extends HTMLInputElement ? number : never
  'bind:number'?: E extends HTMLInputElement ? number : never
  debounce?: number
  action?: E extends HTMLButtonElement
    ? string | { (): Promise<unknown>; readonly pending: boolean }
    : unknown
  pending?: E extends HTMLButtonElement ? Child : unknown
  'bind:values'?: E extends HTMLSelectElement ? string[] : never
  'bind:committed'?: E extends HTMLInputElement | HTMLTextAreaElement ? string : never
  onDoubleClick?: Handler<E, MouseEvent>
  [attr: string]: unknown
}
type Tags = HTMLElementTagNameMap & Omit<SVGElementTagNameMap, keyof HTMLElementTagNameMap>
type Elements = { [K in keyof Tags]: DOMAttributes<Tags[K]> }

type Update<K extends string> = `onUpdate${Capitalize<K>}`
type BindingKey<P> = {
  [K in keyof P & string]: K extends 'children' | 'ref' | 'key' | 'constructor' | 'prototype'
    ? never
    : K extends Capitalize<K> | `onUpdate${string}`
      ? never
      : Update<K> extends keyof P
        ? NonNullable<P[Update<K>]> extends (...args: infer Args) => unknown
          ? Args extends [P[K]]
            ? K
            : never
          : never
        : never
}[keyof P & string]

type BindingPair<P, K extends keyof P & string> =
  | (Pick<P, K | (Update<K> & keyof P)> & { [A in `bind:${K}`]?: never })
  | ({ [A in `bind:${K}`]: P[K] } & { [A in K | Update<K>]?: never })

// Intersect the per-model choices without merging unrelated required props.
// A component with two models can use shorthand for either, both or neither.
type Bindings<P, K extends keyof P & string = BindingKey<P>> = [K] extends [never]
  ? P
  : Omit<P, K | Update<K>> &
      ({ [A in K]: (props: BindingPair<P, A>) => void }[K] extends (props: infer Choices) => void
        ? Choices
        : never)

type ComponentAttributes<P> = P extends unknown
  ? Bindings<P> &
      ('key' extends keyof P ? unknown : { key?: PropertyKey }) &
      ('ref' extends keyof P ? unknown : { ref?: { current: any } | ((instance: any) => void) })
  : never

declare global {
  namespace JSX {
    type Element = Node
    type LibraryManagedAttributes<C, P> = ComponentAttributes<P>
    type ElementType = keyof IntrinsicElements | ((props: any) => Child)
    interface ElementChildrenAttribute {
      children: {}
    }
    interface IntrinsicElements extends Elements {}
  }
}
