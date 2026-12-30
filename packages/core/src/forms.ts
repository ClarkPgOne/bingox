import { formRebases, formTickets, resetReads, revokeFormSave } from './draft-context.js'
import { preedit } from './preedit.js'
import { ControlField, currentReaction, hasOwner, Reaction } from './mount-context.js'
import {
  createDependency,
  effect,
  element,
  flushSync,
  isTracking,
  signal,
  onCleanup,
  untrack,
  type Child,
  type Dependency,
  type Signal,
} from './index.js'

type Target = [Record<PropertyKey, unknown>, PropertyKey]
type Binding = Signal<unknown> | [() => unknown, (value: unknown) => void]
type Props = Record<string, string | boolean | (() => unknown) | Binding>

function property(key: PropertyKey) {
  return typeof key === 'number' ? String(key) : key
}

function read(binding: Binding) {
  return Array.isArray(binding) ? binding[0]() : binding.value
}

function write(binding: Binding, value: unknown) {
  if (Array.isArray(binding)) binding[1](value)
  else binding.value = value
}

function listen(node: Element, event: string, callback: EventListener) {
  // Let handlers on this control observe the new model during the same event.
  onCleanup(() => node.removeEventListener(event, callback, true))
  node.addEventListener(event, callback, true)
}

class InputEffect extends Reaction {
  revision = 0
  dispatch?: Event
  view?: Window | null
  captureRevision = 0
  handled?: string
  rearm?: () => void
  private deferred?: ReturnType<typeof setTimeout>
  constructor(
    private sync: (tracking: true) => void,
    private node: TextInput,
    private completed: () => Completion | undefined,
  ) {
    super()
  }
  protected override execute() {
    this.dispatch = undefined
    this.sync(true)
    this.watchSelectors()
  }
  // A computed unlinks its inputs on the first selection. Until the render,
  // listen to those inputs too, so an earlier capture handler's second switch
  // cannot hide behind the already invalidated selector. Normal reaction
  // cleanup drops these links on the next run or disposal.
  watchSelectors() {
    if (!this.view || this.stopped || !this.completed()) return
    this.follow(this.firstDep)
    this.follow(this.second)
    // Tracking a nested selector can extend this list. Links are unique.
    if (this.rest) for (const dep of this.rest) this.follow(dep)
  }
  private follow(dep?: Dependency) {
    const selector = dep?.computed
    if (!selector) return
    selector.firstDep?.track(this)
    selector.second?.track(this)
    if (selector.rest) for (const source of selector.rest) source.track(this)
  }
  selector = false
  override link(source: Dependency) {
    super.link(source)
    if (source.computed || 'value' in source) this.selector = true
  }
  // Outside a shadow tree, the browser retargets a composed event to its
  // host. Walk outward from the focused field so closed roots work too.
  matches(target: EventTarget | null) {
    let node: Node | undefined = this.node
    while (node && node !== target) {
      const root = node.getRootNode()
      if (root.nodeType !== 11) return false
      node = (root as ShadowRoot).host
    }
    return !!node
  }
  override invalidate() {
    // Older getter/setter pairs expose no receiver. Count invalidations so
    // an equal-valued switch is visible before the next flush.
    this.revision++
    // A pre-existing window listener may run before our capture listener.
    // When available, the current event identifies a switch inside capture.
    if (!this.dispatch?.eventPhase && this.view) {
      const event = this.view.event as InputEvent | undefined
      if (
        event?.eventPhase === 1 &&
        event.type === 'input' &&
        event.isComposing &&
        this.matches(event.target)
      ) {
        this.dispatch = event
      } else if (event?.eventPhase && event.type !== 'compositionend' && this.completed()) {
        // A nested listener can hide input behind an unrelated window.event.
        // A listener added during window capture cannot run in that same
        // capture phase. Its next call proves this selection preceded input.
        this.dispatch = event
        this.rearm?.()
      }
    }
    if (this.dispatch?.eventPhase && !edits.get(this.node)?.composing) this.captureRevision++
    super.invalidate()
  }
  override run(synchronousRead?: boolean) {
    // During trusted input a flush between capture listeners can cancel the
    // IME and turn its commit into an ordinary keystroke on the next record.
    // Defer only during this dispatch, even if propagation stops early.
    if (
      !synchronousRead &&
      this.dispatch &&
      (this.dispatch.eventPhase || this.view?.event?.eventPhase)
    ) {
      this.deferred ??= setTimeout(() => {
        this.deferred = undefined
        super.run()
      })
      return
    }
    super.run(synchronousRead)
  }
  override stop() {
    clearTimeout(this.deferred)
    super.stop()
  }
}

// A trusted beforeinput can flush an ancestor's record switch even before
// capture reaches the field. Replacing its value at that point aborts the
// native insertion in WebKit. Wait for the real input, then apply just the
// inserted text to the replacement at the original selection.
function textEdits(
  node: TextInput,
  observer: InputEffect,
  prepare: (event?: InputEvent, selected?: boolean) => void,
  clear: () => void,
) {
  let root: Node | undefined
  let dispatch: Event | undefined
  let prepared: Event | undefined
  let insertion: { start: number; end: number; value?: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function settle(event?: Event) {
    observer.dispatch = dispatch = prepared = undefined
    const edit = insertion
    insertion = undefined
    clearTimeout(timer)
    timer = undefined
    if (!event) clear()
    if (edit?.value !== undefined) {
      node.value = edit.value
      const input = event as InputEvent | undefined
      if (input?.isTrusted && input.inputType === 'insertText' && input.data) {
        const start = Math.min(edit.start, node.value.length)
        const end = Math.min(edit.end, node.value.length)
        if (
          node.maxLength < 0 ||
          node.value.length - (end - start) + input.data.length <= node.maxLength
        )
          node.setRangeText(input.data, start, end, 'end')
      }
    }
    if (event) observer.handled = node.value
  }
  function capture(event: Event, early = false) {
    const input = event as InputEvent
    // Closed roots expose only the host here. Capture before a listener on
    // the root can switch the record, even if window.event is unavailable.
    if (event.target !== node && !(early && observer.matches(event.target))) return
    // An ancestor may have stopped the preceding input before the field.
    if ((dispatch && !dispatch.eventPhase) || prepared?.defaultPrevented) settle()
    // Some keyboards omit beforeinput. Capture before an ancestor can
    // rebind the control, without rendering over the first composing edit.
    if (event.type === 'input') {
      if (dispatch === event) return
      dispatch = event
      // Snapshot a pending selection before capture can invalidate a computed
      // selector again. A delivered beforeinput already owns this edit.
      const selected = observer.dispatch ? early && observer.dispatch !== event : !!observer.slot
      if (input.isComposing) {
        observer.dispatch = event
        timer ??= setTimeout(settle)
      }
      prepare(input, selected)
      return
    }
    if (!event.isTrusted || input.inputType !== 'insertText' || input.isComposing) return
    if (timer !== undefined) settle()
    const { selectionStart: start, selectionEnd: end } = node
    if (start === null || end === null) return
    insertion = { start, end: !start && end === node.value.length ? Infinity : end }
    // A canceled beforeinput has no corresponding input.
    timer = setTimeout(settle)
  }
  function earlyInput(event: Event) {
    if ((event as InputEvent).isComposing) capture(event, true)
  }
  observer.rearm = focus
  function focus() {
    // A focused control can change trees without an intervening blur.
    const next = node.getRootNode()
    if (root === next) observer.view?.removeEventListener('input', earlyInput, true)
    else {
      release()
      root = next
      observer.view = node.ownerDocument.defaultView
      observer.watchSelectors()
      root.addEventListener('beforeinput', capture, true)
      root.addEventListener('input', capture, true)
    }
    observer.view?.addEventListener('input', earlyInput, true)
  }
  function release() {
    observer.view?.removeEventListener('input', earlyInput, true)
    observer.view = null
    root?.removeEventListener('beforeinput', capture, true)
    root?.removeEventListener('input', capture, true)
    root = undefined
  }
  listen(node, 'focus', focus)
  if (node.matches(':focus')) focus()
  listen(node, 'blur', () => {
    release()
    // Outer capture can blur the control before input reaches its root,
    // even without beforeinput. Preserve unseen text and its original owner
    // until the target handles it or the stopped-event deadline expires.
    const unseen =
      !prepared && !dispatch && observer.handled !== undefined && node.value !== observer.handled
    if (unseen) prepare()
    if (unseen || dispatch?.eventPhase || (prepared && !prepared.defaultPrevented))
      timer ??= setTimeout(settle)
    else settle()
  })
  onCleanup(() => {
    release()
    clearTimeout(timer)
  })
  listen(node, 'beforeinput', (event) => {
    if (event.defaultPrevented) return
    prepared = event
    timer ??= setTimeout(settle)
    const { selectionStart, selectionEnd, value } = node
    prepare(event as InputEvent)
    if (selectionStart !== null && value !== node.value)
      node.setSelectionRange(
        selectionStart,
        selectionStart === 0 && selectionEnd === value.length ? node.value.length : selectionEnd,
      )
  })
  listen(node, 'input', settle)
  return (text: string) => {
    observer.handled = text
    if (insertion) insertion.value = node.value === text ? undefined : text
    else if (node.value !== text) node.value = text
  }
}

function committed(node: HTMLInputElement | HTMLTextAreaElement, binding: Binding) {
  const phase = preedit(node)
  let composing = phase === 'abandoned' ? undefined : phase
  // Compiled member bindings append ownership metadata to the ordinary pair.
  // Signals and older hand-written pairs continue to use their own accessor.
  const target = Array.isArray(binding) && (binding as [...typeof binding, (() => Target)?])[2]
  const opaque = !target && Array.isArray(binding)
  const observer = new InputEffect(sync, node, () => completion)
  const fullRevision = () => observer.revision
  let revision = opaque ? fullRevision : bindingRevision.get(binding)
  const currentRevision = () => revision && untrack(revision)
  function captureRevision() {
    // A pending branch change can replace the getter's dependencies. Track the
    // new branch now, without flushing unrelated jobs or replacing a preedit.
    if (opaque && observer.slot) observer.run(true)
    return currentRevision()
  }
  // A keyboard may omit the trailing input. Do not retain the previous record
  // while waiting to check a conversion delivered after compositionend.
  function capture(receiver = target && untrack(target)) {
    if (!receiver) return
    return [new WeakRef(receiver[0]), property(receiver[1])] as const
  }
  let owner = composing ? capture() : undefined
  let generation: number | undefined
  let completion: Completion | undefined
  let before: [owner: typeof owner, generation: typeof generation] | undefined
  let displayed: typeof before
  const render = textEdits(
    node,
    observer,
    (event, selected) => {
      if (composing || (before && event?.type !== 'beforeinput')) return
      if (event?.type === 'beforeinput') restore()
      before =
        completion && selected && event?.isComposing ? [capture(), currentRevision()] : displayed
    },
    () => (before = undefined),
  )
  function restore() {
    untrack(sync)
  }
  function commit() {
    if (read(binding) !== node.value) write(binding, node.value)
    if (displayed && opaque) displayed[1] = observer.revision
    notify(node)
  }
  function start(mode: 'implicit' | 'explicit') {
    // A canceled second session must not commit the previous record's text.
    // An implicit start already carries the keyboard's first edit.
    if (mode === 'explicit') restore()
    completion = undefined
    composing = mode
    if (mode === 'explicit' || !before) {
      owner = capture()
      generation = captureRevision()
    } else {
      ;[owner, generation] = before
      if (opaque && observer.slot) observer.run(true)
    }
    before = undefined
    notify(node)
  }
  function finish(data?: string) {
    // A compositionend listener can switch records before the keyboard's
    // trailing input. The next implicit composition starts a fresh session.
    if (composing) {
      completion = { echo: node.value, data }
      observer.watchSelectors()
    }
    composing = undefined
    const captured = owner
    const next = captured && target && untrack(target)
    if (
      (next && (next[0] !== captured[0].deref() || property(next[1]) !== captured[1])) ||
      generation !== currentRevision()
    ) {
      if (completion) completion.stale = true
      restore()
      notify(node)
      return
    }
    if (next) {
      // Assign to the checked receiver even if the source uses a getter.
      const [record, key] = next
      if (record[key] !== node.value) record[key] = node.value
      // A model listener can synchronously reset or select another record.
      // The keyboard's trailing conversion still belongs to the original one.
      if (!bindingRevision.has(record)) generation = currentRevision()
      notify(node)
    } else {
      commit()
      // The setter itself may have invalidated a reactive accessor. Arm the
      // conversion check before the user's compositionend handler can run.
      if (opaque && completion) generation = captureRevision()
    }
  }
  function reset() {
    before = undefined
    if (composing) completion = { stale: true }
    else if (completion) completion.stale = true
    owner = undefined
    composing = undefined
    trackDraft(node)
    restore()
  }
  edits.set(node, {
    pending: false,
    rejected: false,
    get composing() {
      return !!composing
    },
    reset,
  })
  if (composing) trackDraft(node)
  onCleanup(() => forgetEdit(node))
  listen(node, 'compositionstart', () => start('explicit'))
  listen(node, 'compositionend', (event) => {
    const data = (event as CompositionEvent).data
    if (completion) {
      repeatEnd(completion, node.value, data)
      restore()
      return
    }
    finish(data)
  })
  listen(node, 'focus', () => {
    if (composing) {
      reset()
      notify(node)
    }
    if (completion) completion.refocused = true
  })
  listen(node, 'input', (event) => {
    if (completion && trailingInput(completion, node, event as InputEvent)) {
      before = undefined
      const last = completion
      if (!(event as InputEvent).isComposing) completion = undefined
      if (last.stale || node.value === last.echo || (opaque && read(binding) !== last.echo))
        return restore()
      // A conversion may replace the preedit. Check its original owner again.
      return finish()
    }
    completion = undefined
    if ((event as InputEvent).isComposing) {
      if (!composing) start('implicit')
      else notify(node)
      return
    }
    if (composing === 'implicit') finish()
    else if (!composing) {
      const edit = before ?? displayed
      if (!edit) return commit()
      ;[owner, generation] = edit
      before = undefined
      finish()
    }
  })
  function sync(tracking?: true) {
    // Capture the owner of the rendered text. An input without beforeinput
    // can reach us after a capture listener has already selected another row.
    const receiver = target && target()
    observer.selector = false
    const value = receiver ? receiver[0][receiver[1]] : read(binding)
    if (tracking && receiver) {
      // An ordinary data field adds no dependency beyond its row selector.
      // A proxy can expose the same descriptor and read a second reactive
      // selector in its get trap. Guard its writes like an opaque binding.
      revision =
        bindingRevision.get(receiver[0]) ??
        ('value' in (Object.getOwnPropertyDescriptor(...receiver) ?? {})
          ? observer.selector
            ? fullRevision
            : undefined
          : () => observer.captureRevision)
    }
    if (typeof value !== 'string') throw new TypeError('BingoX: bind:committed expects a string')
    if (!composing) {
      if (receiver || revision) displayed = [capture(receiver), revision?.()]
      render(value)
    }
  }
  observer.start()
  if (composing) generation = currentRevision()
}

function values(binding: Binding) {
  const current = read(binding)
  if (!Array.isArray(current) || current.some((v) => typeof v !== 'string'))
    throw new TypeError('BingoX: bind:values expects an array of strings')
  return new Set<string>(current)
}

function multiple(node: HTMLSelectElement, binding: Binding, draft?: Set<string>) {
  if (!node.multiple) throw new TypeError('BingoX: bind:values requires a multiple select')
  function commit(selected?: Set<string>) {
    const previous = values(binding)
    const next = new Set<string>()
    for (const option of node.options) {
      const fixed =
        option.disabled ||
        (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)
      const include = fixed
        ? previous.has(option.value)
        : selected
          ? selected.has(option.value)
          : option.selected
      if (include) next.add(option.value)
    }
    write(binding, [...next])
  }
  if (draft) untrack(() => commit(draft))
  const field: ControlField & { stale?: (event: Event) => boolean } = new ControlField()
  listen(node, 'change', (event) => {
    if (field.stale?.(event)) return field.invalidate()
    commit()
  })
  field.execute = () => {
    field.stale = undefined
    const model = values(binding)
    for (const option of node.options) {
      const selected = model.has(option.value)
      if (option.selected !== selected) option.selected = selected
    }
  }
  field.start()
  watchOptions(node, () => field.run())
}

// A browser can auto-select an option without changing the model. Keep the
// observer local to a select and out of applications that only use text inputs.
function watchOptions(node: HTMLSelectElement, update: () => void) {
  const observer = new MutationObserver(update)
  observer.observe(node, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: ['value'],
  })
  onCleanup(() => observer.disconnect())
}

/** Compiler entry for controls that need more than a scalar property binding. */
export function formElement(
  tag: string | HTMLElement,
  props: Props,
  children: Child[],
  draft?: Set<string>,
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const {
    'bind:values': choices,
    'bind:committed': text,
    'bind:smart': smart,
    ref,
    ...ordinary
  } = props
  const node = element(tag, ordinary, children)
  if (choices && node instanceof HTMLSelectElement) multiple(node, choices as Binding, draft)
  else if (node instanceof HTMLSelectElement && ordinary['bind:value']) {
    if (node.multiple) throw new TypeError('BingoX: use bind:values for multiple selects')
    // The scalar binding already owns change events and numeric coercion.
    const source = ordinary['bind:value'] as Binding
    watchOptions(node, () => {
      const value = String(read(source) ?? '')
      if (node.value !== value || (value === '' && node.selectedIndex < 0)) node.value = value
    })
  } else if (text && (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement))
    committed(node, text as Binding)
  else if (smart && (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) {
    const attach = (smart as () => (input: typeof node) => void)()
    attach(node)
  } else throw new TypeError('BingoX: incompatible form control')
  if (ref) untrack((ref as () => (element: Element) => void)(), node)
  return node
}

export interface InputBinding<T> {
  format(value: T): string
  parse(text: string): T | undefined
  edit?(value: T): string
}
export function defineBinding<T>(codec: InputBinding<T>) {
  return codec
}

// Adjacent prices usually share the same currency. Keep one stateless codec
// instead of constructing a formatter per row or retaining every currency.
let lastMoney: { currency: string; codec: InputBinding<number> } | undefined
function money(currency: string): InputBinding<number> {
  if (lastMoney?.currency === currency) return lastMoney.codec
  const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency })
  const places = formatter.resolvedOptions().maximumFractionDigits ?? 2
  // Splitting integer digits avoids rounding away the last minor unit when
  // a large, but still safe, integer is divided by a decimal scale.
  function decimal(value: number) {
    if (!Number.isSafeInteger(value))
      throw new TypeError('BingoX: bind:money expects integer minor units')
    const sign = value < 0 || Object.is(value, -0) ? '-' : ''
    const digits = String(Math.abs(value)).padStart(places + 1, '0')
    return sign + (places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits)
  }
  const codec: InputBinding<number> = {
    format(value) {
      const [whole, fraction] = decimal(value).split('.')
      return formatter
        .formatToParts(Number(whole))
        .map((part) => (part.type === 'fraction' ? fraction : part.value))
        .join('')
    },
    edit: decimal,
    parse(text) {
      const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text)
      if (!match || (match[3]?.length ?? 0) > places) return
      const minor = Number(match[1] + match[2] + (match[3] ?? '').padEnd(places, '0'))
      return Number.isSafeInteger(minor) ? minor : undefined
    },
  }
  lastMoney = { currency, codec }
  return codec
}
const numeric: InputBinding<number> = {
  format: String,
  parse(text) {
    if (!/^[+-]?(?:\d+|\d*\.\d+)$/.test(text)) return
    const value = Number(text)
    if (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
      return value
  },
}

type TextInput = HTMLInputElement | HTMLTextAreaElement
// A reset can race with the keyboard's last compositionend and its input echo.
// An explicit ordinary edit starts a new session, even when the text matches.
// Some engines omit the input type but deliver the converted text as data.
type Completion = {
  echo?: string
  data?: string
  repeated?: { echo: string; data?: string }
  stale?: boolean
  refocused?: boolean
}
function repeatEnd(last: Completion, echo: string, data?: string) {
  // A blur can produce a second end with the converted text. Either end
  // may supply the eventual untyped echo, so keep both without re-committing.
  if (last.echo === undefined) {
    last.echo = echo
    last.data = data
  } else if (last.echo !== echo || (data && last.data !== data)) {
    last.repeated = { echo, data }
  }
}
function trailingInput(last: Completion, node: TextInput, event: InputEvent) {
  // After a reset and refocus, composing input opens a fresh implicit session.
  // An isolated non-composing conversion can still belong to the reset field.
  if (event.isComposing) return !last.refocused && last.echo === undefined
  if (event.inputType)
    return (
      event.inputType === 'insertFromComposition' || event.inputType === 'insertCompositionText'
    )
  // Refocusing does not rule out a trailing conversion. Without a type
  // or data, though, matching text alone can be a fresh edit after focus.
  if (last.refocused && !event.data) return false
  return (
    node.value === last.echo ||
    node.value === last.repeated?.echo ||
    (!!event.data &&
      (event.data === last.data ||
        event.data === last.repeated?.data ||
        (last.refocused && last.stale && last.echo === undefined)))
  )
}

// Keep draft ownership on the control. Form association may change while a
// debounce timer is pending, including when the control lives outside the form.
type Edit = {
  readonly pending: boolean
  readonly composing: boolean
  readonly rejected: boolean
  draft?: WeakRef<TextInput>
  flush?(): void
  reset(): void
}
const edits = new WeakMap<Element, Edit>()
// Only an unfinished edit can affect dirty, edited or pending independently
// of the model. Keep this index sparse and resolve the live owner on reads:
// form attributes, IDs and DOM moves can all change before observer delivery.
const drafts = new Set<WeakRef<TextInput>>()
function trackDraft(node: TextInput) {
  const edit = edits.get(node)
  if (!edit) return
  if (edit.composing || edit.pending || edit.rejected) {
    edit.draft ??= new WeakRef(node)
    drafts.add(edit.draft)
  } else if (edit.draft) drafts.delete(edit.draft)
}
function forgetEdit(node: TextInput) {
  const draft = edits.get(node)?.draft
  if (draft) drafts.delete(draft)
  edits.delete(node)
}

const changes = new WeakMap<HTMLFormElement, (name?: string) => void>()
// Association is scoped to a tree. A shadow root does not share the document's
// IDs, mutation records or event targets.
type FormRoot = Document | DocumentFragment

function fieldEdit(event: Event) {
  const control = event.target as HTMLInputElement
  const owner = control.form
  // An unrelated custom element can expose a form ID instead of a node.
  const change = owner && changes.get(owner)
  if (!change) return
  if (
    event.currentTarget === owner ||
    (event.currentTarget === window.Node.prototype.getRootNode.call(control) &&
      !window.Node.prototype.contains.call(owner, control))
  ) {
    change(control.name)
  }
}

// Named controls can shadow form.elements, form.noValidate and even
// form.checkValidity. Resolve the native properties lazily for server imports.
function controlsOf(form: HTMLFormElement) {
  return Object.getOwnPropertyDescriptor(window.HTMLFormElement.prototype, 'elements')!.get!.call(
    form,
  ) as HTMLFormControlsCollection
}

// Native :valid accounts for controls associated from outside the form. Some DOM
// implementations dispatch invalid events while matching it. Probe a detached
// control once, then read live validity without checking or caching user data.
let silentValidity: boolean | undefined
let staleForm = false
let staleSelect = false
function nativeValidity(form: HTMLFormElement, errors?: Partial<Record<string, string>>) {
  if (silentValidity === undefined) {
    const probe = document.createElement('form')
    const field = document.createElement('input')
    field.name = 'probe'
    field.required = true
    probe.append(field)
    let emitted = false
    field.oninvalid = () => {
      emitted = true
    }
    const rejected = !probe.matches(':valid') && probe.querySelector('[name]:invalid') === field
    field.value = 'ok'
    silentValidity = rejected && probe.matches(':valid') && !emitted
    if (silentValidity) {
      // Some engines keep both :valid and :invalid stale after changing
      // the selected option's value, even though select.validity is current.
      const select = document.createElement('select')
      const option = document.createElement('option')
      select.required = true
      select.append(option)
      probe.append(select)
      option.value = 'ok'
      // Firefox can update the form selector before the control selector.
      staleForm = !probe.matches(':valid')
      staleSelect = select.matches(':invalid')
      option.value = ''
      staleForm ||= probe.matches(':valid')
      staleSelect ||= !select.matches(':invalid')
    }
  }
  let fields: Iterable<Element>
  if (!silentValidity) {
    fields = controlsOf(form)
  } else if (staleForm && mayHaveSelect(form)) {
    // Either selector can be stale in either direction. Check the live
    // validity of every select and any other potentially invalid control.
    fields = fieldsInTree(form, ':is(:invalid,select)')
  } else {
    const valid = window.Element.prototype.matches.call(form, ':valid')
    if (valid || !errors) return valid
    fields = fieldsInTree(form, staleSelect ? '[name]:is(:invalid,select)' : '[name]:invalid')
  }
  let valid = true
  for (const node of fields) {
    const control = node as HTMLInputElement
    if (control.form !== form || !control.willValidate || control.validity.valid) continue
    if (!errors) return false
    valid = false
    if (control.name) errors[control.name] = control.validationMessage
  }
  return valid
}

// The live tag collection reflects same-task insertion and removal. Only a
// document root can rule out both local and external selects this way.
function mayHaveSelect(form: HTMLFormElement) {
  const root = window.Node.prototype.getRootNode.call(form)
  return (
    root.nodeType !== window.Node.DOCUMENT_NODE ||
    !!window.Document.prototype.getElementsByTagName.call(root, 'select')[0]
  )
}

// Named controls can mask the form's id, attribute and traversal methods.
function attribute(node: Element, name: string) {
  return window.Element.prototype.getAttribute.call(node, name)
}

// Only fields with a form attribute can normally belong to a form from
// outside its subtree. Keep both sets in tree order for repeated field names.
function fieldsInTree(form: HTMLFormElement, selector: string) {
  const element = window.Element.prototype
  // The HTML parser can associate table fields without an explicit form
  // attribute, even when the form element is empty.
  const table = element.closest.call(form, 'table')
  const local = element.querySelectorAll.call(form, selector)
  if (!table && !attribute(form, 'id')) return local
  const root = window.Node.prototype.getRootNode.call(form) as ParentNode
  if (root === form) return local
  const prototype =
    root.nodeType === window.Node.DOCUMENT_NODE
      ? window.Document.prototype
      : root.nodeType === window.Node.DOCUMENT_FRAGMENT_NODE
        ? window.DocumentFragment.prototype
        : window.Element.prototype
  if (table) return prototype.querySelectorAll.call(root, selector)
  const linked = prototype.querySelectorAll.call(root, '[form]' + selector)
  if (!linked.length) return local
  const before: Element[] = []
  const after: Element[] = []
  for (const field of linked) {
    if ((field as HTMLInputElement).form !== form) continue
    const position = window.Node.prototype.compareDocumentPosition.call(form, field)
    if (position & window.Node.DOCUMENT_POSITION_CONTAINED_BY) continue
    if (position & window.Node.DOCUMENT_POSITION_PRECEDING) before.push(field)
    else after.push(field)
  }
  return [...before, ...local, ...after]
}

const constraints = [
  'value',
  'selected',
  'checked',
  'size',
  'required',
  'disabled',
  'readonly',
  'pattern',
  'min',
  'max',
  'step',
  'minlength',
  'maxlength',
  'multiple',
  'type',
  'name',
  'form',
]
const membership = new WeakMap<HTMLFormElement, () => boolean>()
const fieldsSelector = 'input,select,textarea,option'
const externalSelector = ':is(input[form],select[form],textarea[form],form)'

function changedAttribute(record: MutationRecord) {
  return attribute(record.target as Element, record.attributeName!) !== record.oldValue
}

// Moving the first legend changes which controls escape a disabled fieldset.
function legendChange(record: MutationRecord) {
  if (record.type !== 'childList' || (record.target as Element).localName !== 'fieldset')
    return false
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) if ((node as Element).localName === 'legend') return true
  }
  return false
}

function optionParent(record: MutationRecord) {
  const node =
    record.type === 'characterData' ? record.target.parentElement : (record.target as Element)
  return node?.localName === 'option' ? node : null
}

// A form may be detached or inside a shadow root. Observe its own controls
// locally and ignore text, status output and unrelated conditional markup.
function affectsFields(record: MutationRecord) {
  if (legendChange(record) || (record.type !== 'attributes' && optionParent(record))) return true
  if (record.type === 'attributes') {
    const target = record.target as Element
    if (target.localName === 'button' && record.attributeName === 'disabled') return false
    return changedAttribute(record)
  }
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (node.nodeType !== 1) continue
      const element = node as Element
      if (
        element.matches(fieldsSelector) ||
        (element.firstElementChild && element.querySelector(fieldsSelector))
      )
        return true
    }
  }
  return false
}

// A fieldset can disable a nested form's controls even when the form has no
// ID. Share one observer per root and inspect only the affected subtrees.
const associations = new WeakMap<FormRoot, { count: number; observer: MutationObserver }>()
function observeOwners(root: FormRoot) {
  root.addEventListener('input', fieldEdit, true)
  root.addEventListener('change', fieldEdit, true)
  const observer = new window.MutationObserver((records) => {
    const updates = new Set<() => boolean>()
    function include(form: Element | null) {
      const update = form && membership.get(form as HTMLFormElement)
      if (update) updates.add(update)
    }
    function add(id: string | null) {
      if (id) include(root.getElementById(id))
    }
    function inspect(element: Element) {
      if (element.localName === 'form') include(element)
      else add(attribute(element, 'form'))
    }
    for (const record of records) {
      const option = optionParent(record)
      if (option) add(option.closest('select')?.getAttribute('form') ?? null)
      if (record.type === 'characterData') continue
      if (record.type === 'attributes') {
        if (!changedAttribute(record)) continue
        if (record.attributeName === 'form') add(record.oldValue)
        const target = record.target as Element
        add(attribute(target, 'form'))
        if (target.localName === 'fieldset' && record.attributeName === 'disabled')
          target.querySelectorAll(externalSelector).forEach(inspect)
      } else {
        const target = record.target as Element
        if (legendChange(record)) target.querySelectorAll(externalSelector).forEach(inspect)
        if (target.localName === 'select' || target.localName === 'optgroup')
          add(target.closest('select')?.getAttribute('form') ?? null)
        for (const nodes of [record.addedNodes, record.removedNodes]) {
          for (const node of nodes) {
            if (node.nodeType !== 1) continue
            const element = node as Element
            if (window.Element.prototype.matches.call(element, externalSelector)) inspect(element)
            if (element.firstElementChild)
              window.Element.prototype.querySelectorAll
                .call(element, externalSelector)
                .forEach(inspect)
          }
        }
      }
    }
    let changed = false
    for (const update of updates) if (update()) changed = true
    if (changed) flushSync()
  })
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeOldValue: true,
    attributeFilter: constraints,
  })
  return { count: 0, observer }
}

// A hidden subtree has no size to observe. A connection callback still
// fires when it joins a closed shadow root. Register lazily, without
// retaining a form in the registry or relying on an application tag name.
const attachmentTags = new WeakMap<CustomElementRegistry, string>()
const attachments = new WeakMap<Element, () => void>()
function connectionTarget(doc: Document, notify: () => void) {
  const view = doc.defaultView
  if (!view?.customElements) return doc.createElement('span')
  const registry = view.customElements
  let tag = attachmentTags.get(registry)
  if (!tag) {
    tag = 'bingox-form-attachment'
    while (registry.get(tag)) tag += '-'
    registry.define(
      tag,
      class extends view.HTMLElement {
        connectedCallback() {
          const callback = attachments.get(this)
          if (callback) queueMicrotask(callback)
        }
      },
    )
    attachmentTags.set(registry, tag)
  }
  const target = doc.createElement(tag)
  attachments.set(target, notify)
  return target
}

function watchFields(
  node: HTMLFormElement,
  doc: Document,
  refresh: () => void,
  version: () => number,
) {
  let root: FormRoot | undefined
  let detached: Node | undefined
  let resize: ResizeObserver | undefined
  let attachment: HTMLElement | undefined
  function releaseAttachment() {
    if (!attachment) return
    attachments.delete(attachment)
    attachment.remove()
    attachment = undefined
  }
  const observer = new window.MutationObserver((records) => {
    // A child can be the only box that signals a later shadow attachment.
    // Observe replacements and release removed descendants while detached.
    if (
      resize &&
      records.some(
        (r) => r.type === 'childList' || r.attributeName === 'form' || r.attributeName === 'id',
      )
    ) {
      if (register()) {
        if (update()) flushSync()
        return
      }
      observeLayout()
    }
    if (records.some(affectsFields) && update()) flushSync()
  })
  const options = {
    childList: true,
    subtree: true,
    characterData: true,
    attributeOldValue: true,
    attributeFilter: [...constraints, 'id'],
  }
  observer.observe(node, options)
  function observeLayout() {
    if (!resize || !detached) return
    resize.disconnect()
    // The form and its container may both use display:contents. A wrapper
    // or linked sibling can be the only box that signals shadow attachment.
    if (detached !== node) {
      const getParent = Object.getOwnPropertyDescriptor(
        window.Node.prototype,
        'parentElement',
      )!.get!
      let parent = getParent.call(node)
      while (parent) {
        resize.observe(parent)
        parent = getParent.call(parent)
      }
      // Browsers exclude detached siblings from form.elements until insertion.
      const id = attribute(node, 'id')
      if (id) {
        for (const field of window.Element.prototype.querySelectorAll.call(detached, '[form]'))
          if (attribute(field, 'form') === id) resize.observe(field)
      }
    }
    resize.observe(node)
    // An outer fieldset also affects anonymous forms. Keep one connection
    // target even if neither the form nor any descendant has a layout box.
    if (!attachment || attachment.parentNode !== node) {
      attachment ??= connectionTarget(doc, reattach)
      attachment.setAttribute('aria-hidden', 'true')
      attachment.style.cssText =
        'position:fixed;top:0;left:0;width:1px;height:1px;visibility:hidden;pointer-events:none'
      window.Node.prototype.appendChild.call(node, attachment)
    }
    // Any number of display:contents wrappers may surround the first box.
    for (const child of window.Element.prototype.querySelectorAll.call(
      node,
      ':not(option, optgroup)',
    ))
      resize.observe(child)
  }
  function reattach() {
    if (membership.get(node) === update && register() && update()) flushSync()
  }
  function unregister() {
    if (!root) return
    const entry = associations.get(root)!
    if (!--entry.count) {
      entry.observer.disconnect()
      root.removeEventListener('input', fieldEdit, true)
      root.removeEventListener('change', fieldEdit, true)
      associations.delete(root)
    }
  }
  function register() {
    const tree = window.Node.prototype.getRootNode.call(node)
    const next =
      tree.nodeType === window.Node.DOCUMENT_FRAGMENT_NODE ||
      tree.nodeType === window.Node.DOCUMENT_NODE
        ? (tree as FormRoot)
        : doc
    // Inserting a detached container into a shadow root produces no document
    // mutation. Until attached, watch the container for constraint changes and
    // the first layout for associations outside the container. No polling.
    const container = next !== tree && root ? tree : undefined
    const moved = container !== detached
    if (moved) {
      observer.disconnect()
      observer.observe(node, options)
      resize?.disconnect()
      resize = undefined
      detached = container
      if (!container) releaseAttachment()
      if (container) {
        if (container !== node) observer.observe(container, options)
        if (window.ResizeObserver) {
          resize = new window.ResizeObserver(reattach)
          observeLayout()
        }
      }
    }
    if (next === root) return moved
    unregister()
    const entry = associations.get(next) ?? observeOwners(next)
    entry.count++
    associations.set(next, entry)
    root = next
    return true
  }
  // A validity reader may itself render an input. Only invalidate again
  // when the observable state of the controls actually changes. Keep no
  // control references and do no extra work on ordinary input events.
  let last: string | undefined
  let seen = -1
  function update() {
    register()
    const affected = []
    for (const field of controlsOf(node)) {
      const edit = edits.get(field)
      const control = field as HTMLInputElement
      const error = control.willValidate && !control.validity.valid
      if (error || edit?.composing || edit?.pending || edit?.rejected) {
        affected.push([
          control.name,
          error && control.validationMessage,
          edit?.composing,
          edit?.pending,
          edit?.rejected,
        ])
      }
    }
    const signature = JSON.stringify(affected)
    if (seen === version() && last === signature) return false
    last = signature
    refresh()
    seen = version()
    return true
  }
  membership.set(node, update)
  register()
  // JSX refs can run before insertion. Bind the final shadow root once the
  // host has mounted, unless cleanup has already released this attachment.
  if (root === doc) queueMicrotask(reattach)
  onCleanup(() => {
    resize?.disconnect()
    observer.disconnect()
    releaseAttachment()
    membership.delete(node)
    unregister()
  })
}

function notify(node: TextInput) {
  trackDraft(node)
  const form = node.form
  if (form) changes.get(form)?.()
}

// Native validation precedes submit. A delayed write can change a different
// field's constraints, so validate again after all writes and dependent effects.
function settle(form: HTMLFormElement, event?: Event) {
  flushSync()
  const controls = Array.from(controlsOf(form))
  if (controls.some((field) => edits.get(field)?.composing)) return false
  for (const field of controls) {
    const edit = edits.get(field)
    if (edit?.pending) edit.flush?.()
  }
  flushSync()
  // A draft submission can skip native constraints after pending edits settle.
  // Explicit validate() has no submitter and always runs native checks.
  const submitter = (event as SubmitEvent | undefined)?.submitter
  const draft =
    !!event &&
    (window.Element.prototype.hasAttribute.call(form, 'novalidate') ||
      !!submitter?.hasAttribute('formnovalidate'))
  for (const field of controlsOf(form)) {
    const edit = edits.get(field)
    if (edit?.pending || edit?.composing || (draft && edit?.rejected)) return false
  }
  return draft || window.HTMLFormElement.prototype.checkValidity.call(form)
}

// A failed flush or validator must not allow an application submit handler
// to observe stale values. Report a thrown error through the event as usual.
function guardSubmit(event: Event, validate: () => boolean) {
  let allowed = false
  try {
    allowed = validate()
  } finally {
    if (!allowed) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }
}

function option(value: Props[string]) {
  return typeof value === 'function' ? value() : value
}

/** The compiler keeps these options off the DOM and all ordinary scalar bindings on their fast path. */
export function smartInput(
  props: Props,
  name: string,
  custom: InputBinding<unknown> | null,
  server: boolean,
): Props {
  const { ['bind:' + name]: source, debounce, currency, ...ordinary } = props
  const revision = bindingRevision.get(source as object)
  function current() {
    if (typeof source === 'function') {
      const [record, key] = source() as Target
      return {
        record,
        key: property(key),
        value: record[key],
        stamp: bindingRevision.get(record)?.(),
      }
    }
    return {
      record: undefined,
      key: revision?.(),
      value: read(source as Binding),
    }
  }
  const delay = Number(option(debounce) ?? 0)
  if (!Number.isFinite(delay) || delay < 0 || delay > 2147483647)
    throw new RangeError('BingoX: invalid debounce delay')
  const isNumber =
    name === 'number' || (name === 'value' && typeof untrack(current).value === 'number')
  const codec: InputBinding<unknown> =
    custom ??
    (name === 'money'
      ? money(String(option(currency) ?? 'USD'))
      : isNumber
        ? numeric
        : { format: String, parse: (text: string) => text })
  if (server) return { ...ordinary, value: codec.format(untrack(current).value) }

  // Apply reactive limits together so that a draft never sees a new minimum
  // with the old step. Keep static attributes on the normal DOM path.
  const limits = ['min', 'max', 'step'].filter((key) => typeof ordinary[key] === 'function')
  for (const key of limits) delete ordinary[key]

  function attach(node: TextInput) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: { text: string; value: unknown } | undefined
    let rejected: typeof pending
    let disposed = false
    let submitRoot: Node | undefined
    let submitOwner: HTMLFormElement | null = null
    let composing: 'explicit' | 'implicit' | undefined
    let blurred = false
    let formattedOnBlur: string | undefined
    let completion: Completion | undefined
    let editing = node.ownerDocument.activeElement === node
    let previous = untrack(current)
    let before: typeof previous | undefined
    const observer = new InputEffect(sync, node, () => completion)
    const render = textEdits(
      node,
      observer,
      (event, selected) => {
        if (composing || (before && event?.type !== 'beforeinput')) return
        // Blur alone can see a completed preedit. An actual input may
        // replace a digit with itself, so keep its raw text through blur.
        if (!event && completion?.echo === node.value) return
        if (event?.type === 'beforeinput') untrack(sync)
        before = completion && selected && event?.isComposing ? untrack(current) : previous
      },
      () => {
        before = undefined
        if (blurred && !composing) finishBlur()
      },
    )
    function cancel() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending = undefined
      submitRoot?.removeEventListener('submit', submit, true)
      submitRoot = undefined
      submitOwner?.removeEventListener('submit', submit, true)
      submitOwner = null
      notify(node)
    }
    function display(value: unknown) {
      const text = editing && codec.edit ? codec.edit(value) : codec.format(value)
      formattedOnBlur = undefined
      render(text)
      rejected = undefined
      if (typeof value === 'number') valid(value)
      else {
        node.setCustomValidity('')
        notify(node)
      }
    }
    function sync() {
      const next = current()
      if (composing) return false
      if (
        next.record === previous.record &&
        next.stamp === previous.stamp &&
        Object.is(next.key, previous.key) &&
        Object.is(next.value, previous.value)
      )
        return false
      cancel()
      if (
        completion &&
        (next.record !== previous.record ||
          next.stamp !== previous.stamp ||
          !Object.is(next.key, previous.key))
      )
        completion.stale = true
      previous = next
      display(next.value)
      return true
    }
    function valid(value: unknown) {
      let ok = value !== undefined
      if (typeof value === 'number') {
        const min = node.getAttribute('min')
        const max = node.getAttribute('max')
        const step = Number(node.getAttribute('step'))
        const units = (value - Number(min)) / step
        ok =
          Number.isFinite(value) &&
          (codec !== numeric || !Number.isInteger(value) || Number.isSafeInteger(value)) &&
          !(min !== null && value < Number(min)) &&
          !(max !== null && value > Number(max)) &&
          !(step > 0 && Math.abs(units - Math.round(units)) > 1e-9)
      }
      node.setCustomValidity(ok ? '' : 'Enter a valid value.')
      notify(node)
      return ok
    }
    function assign(value: unknown) {
      if (Object.is(value, previous.value)) return
      if (previous.record) previous.record[previous.key] = value
      else {
        write(source as Binding, value)
        previous.key = revision?.()
      }
      previous.value = value
    }
    function flush() {
      const draft = pending
      cancel()
      // A blur or submit can run before the effect for a new target or range.
      if (draft && !sync() && draft.text === node.value) accept(draft.text, draft.value, true)
    }
    function submit(event: Event) {
      const form = node.form
      if (form && event.target === form) guardSubmit(event, () => settle(form, event))
    }
    function watchSubmit() {
      // A form attribute or a form ID can change while the draft is active.
      // Capture within the current tree and resolve the owner at submit time.
      submitRoot = node.getRootNode()
      submitRoot.addEventListener('submit', submit, true)
      // The entire form may move to a different tree before the next edit.
      submitOwner = node.form
      submitOwner?.addEventListener('submit', submit, true)
      notify(node)
    }
    function input(immediate = false) {
      cancel()
      if (sync()) return false
      const text = node.value
      let value: unknown
      try {
        value = codec.parse(text)
      } catch {
        value = undefined
      }
      // Parsing can dispose the editor. Otherwise validate now so native
      // form submission sees invalid drafts even during the debounce delay.
      if (!disposed) accept(text, value, immediate)
      return true
    }
    function accept(text: string, value: unknown, immediate: boolean) {
      if (!valid(value)) {
        rejected = { text, value }
        trackDraft(node)
        return
      }
      rejected = undefined
      if (!delay || immediate) {
        trackDraft(node)
        return assign(value)
      }
      pending = { text, value }
      timer = setTimeout(flush, delay)
      watchSubmit()
    }
    function revalidate() {
      if (disposed || composing || sync()) return
      if (pending) {
        // Keep the original debounce deadline, even if this limit is temporary.
        valid(pending.value)
      } else if (rejected) {
        // Reuse the parsed edit. A formatted currency string is not an edit.
        if (rejected.text !== node.value || typeof rejected.value !== 'number') return
        accept(rejected.text, rejected.value, !editing)
        if (!editing && !node.validity.customError) display(current().value)
      } else if (typeof previous.value === 'number') valid(previous.value)
    }
    function start(mode: typeof composing) {
      cancel()
      // A beforeinput snapshot belongs to the text already edited, even
      // when an ancestor has selected another record in input capture.
      if (mode === 'explicit') untrack(sync)
      else if (before) previous = before
      else if (completion) previous = untrack(current)
      before = undefined
      completion = undefined
      composing = mode
      watchSubmit()
    }
    function finish(event?: Event) {
      const data = (event as CompositionEvent | undefined)?.data
      if (completion) {
        repeatEnd(completion, node.value, data)
        // Blur can synchronously repeat compositionend. Leave the pending
        // text and its original deadline intact unless the binding changed.
        if (!sync() && !pending && !rejected) display(previous.value)
        return
      }
      if (!composing) return
      composing = undefined
      // Keep the completed edit through a sync triggered by a compositionend
      // listener. A changed receiver, property or query revision invalidates it.
      completion = { echo: node.value, data }
      observer.watchSelectors()
      if (!input(blurred)) completion.stale = true
      if (blurred && !node.validity.customError) {
        display(current().value)
        if (!completion.stale) completion.echo = node.value
      }
      blurred = false
    }
    listen(node, 'compositionstart', () => start('explicit'))
    listen(node, 'compositionend', finish)
    function receive(event: Event) {
      const formatted = formattedOnBlur
      formattedOnBlur = undefined
      if (completion && trailingInput(completion, node, event as InputEvent)) {
        before = undefined
        const last = completion
        if (!(event as InputEvent).isComposing) completion = undefined
        if (last.stale) return display(current().value)
        // A duplicate must not restart a timer or parse formatted money.
        if (last.echo === node.value) {
          sync()
          return
        }
      }
      // Hydration may have missed the start of a composition session.
      if ((event as InputEvent).isComposing) {
        if (!composing) start('implicit')
        return
      }
      completion = undefined
      // An outer listener can blur before root capture sees a same-text
      // edit. The target then sees our own formatted output.
      if (formatted !== undefined && !before && !composing && node.value === formatted) {
        sync()
        return
      }
      if (before) previous = before
      before = undefined
      if (composing === 'implicit') finish()
      else if (!composing) input(blurred)
    }
    listen(node, 'input', (event) => {
      receive(event)
      if (blurred && !composing && !disposed) finishBlur()
    })
    listen(node, 'focus', () => {
      editing = true
      if (blurred && composing) {
        // A keyboard can close without an end event. Wait through blur for a
        // late commit, then abandon only the interrupted preedit on refocus.
        composing = undefined
        completion = { stale: true }
        cancel()
        previous = untrack(current)
        display(previous.value)
      }
      if (completion) completion.refocused = true
      blurred = false
      if (codec.edit && !before && !pending && !composing && !rejected) {
        // The first edit after refocus may arrive without beforeinput.
        // Keep the displayed amount and its owner in sync immediately.
        if (!untrack(sync)) display(previous.value)
        // Preserve whole-field replacement when focus removes formatting.
        node.select()
      }
    })
    listen(node, 'blur', () => {
      editing = false
      // Input capture may move focus after a native deletion. Read the
      // edited text at the target before formatting the blurred field.
      if (composing || before) {
        blurred = true
        // The next key is still cancelable. Commit only the previous edit
        // while its raw text is intact, before blur handlers can rebind.
        if (pending && pending.text === node.value) flush()
      } else finishBlur()
    })
    function finishBlur() {
      blurred = false
      if (pending) flush()
      if (!node.validity.customError) {
        display(current().value)
        if (codec.edit) formattedOnBlur = node.value
        // A trailing input can follow compositionend and a synchronous blur.
        // The displayed currency is now formatted, no longer the raw edit.
        if (completion && !completion.stale) completion.echo = node.value
      }
    }
    edits.set(node, {
      get pending() {
        return !!pending
      },
      get rejected() {
        return !!rejected
      },
      get composing() {
        return !!composing
      },
      flush,
      reset() {
        before = undefined
        if (composing) completion = { stale: true }
        else if (completion) completion.stale = true
        composing = undefined
        blurred = false
        cancel()
        previous = untrack(current)
        display(previous.value)
      },
    })
    onCleanup(() => {
      forgetEdit(node)
      disposed = true
      cancel()
    })
    if (limits.length) {
      let initialized = false
      effect(() => {
        for (const key of limits) {
          const value = option(props[key])
          if (value == null || value === false) node.removeAttribute(key)
          else node.setAttribute(key, value === true ? '' : String(value))
        }
        if (initialized) untrack(revalidate)
        initialized = true
      })
    }
    // Preserve a pre-hydration draft, including an incomplete decimal.
    const phase = preedit(node)
    if (phase === 'abandoned') display(previous.value)
    else if (phase) {
      start(phase)
      blurred = !editing
    } else if (node.value !== node.defaultValue) input(true)
    else display(previous.value)
    observer.start()
  }
  return { ...ordinary, 'bind:smart': () => attach }
}

type Field<T> = keyof T & string
export interface FormState<T> {
  /** Pass as the ref of a single form in the current setup scope. */
  ref(form: HTMLFormElement): void
  readonly dirty: boolean
  readonly edited: readonly Field<T>[]
  /** An uncommitted edit or composition. Track a network request separately. */
  readonly pending: boolean
  readonly valid: boolean
  readonly errors: Readonly<Partial<Record<Field<T>, string>>>
  setError(field: Field<T>, message: string): void
  validate(): boolean
  snapshot(): Readonly<T>
  markSaved(snapshot: Readonly<T>): void
  reset(): void
}

/** Track flat scalar values with matching control names. A save acknowledges
 * the exact submitted snapshot, never the current contents of a live editor. */
export function createForm<
  T extends { [K in keyof T]: string | number | boolean | null | undefined },
>(read: () => T, restore: (snapshot: T) => void, initial?: NoInfer<T>): FormState<T> {
  let form: HTMLFormElement | undefined
  const original = { ...(initial ?? untrack(read)) }
  const baseline = signal(original)
  let savedKeys = Object.keys(original) as Field<T>[]
  const messages = new Map<Field<T>, string>()
  // A rejected draft, IME or delayed write can change without a model change.
  const revision = signal(0)
  let serial = 0
  function refresh() {
    revision.value = ++serial
  }
  // Only tracked native validity readers need a second notification after
  // model bindings update the DOM. Imperative reads always inspect the live form.
  const watchValidity = signal(false)
  function validity(errors?: Partial<Record<string, string>>) {
    void revision.value
    if (isTracking()) watchValidity.value = true
    return form ? nativeValidity(form, errors) : true
  }
  function* active() {
    void revision.value
    if (!form) return
    for (const ref of drafts) {
      const node = ref.deref()
      if (!node) drafts.delete(ref)
      else if (node.form === form && node.type !== 'image') {
        // A two-way binding can read the controller while it is committing.
        const edit = edits.get(node)
        if (edit && (edit.composing || edit.pending || edit.rejected)) yield node
      }
    }
  }
  // Repeated edits can keep dirty true without enumerating the whole model.
  // Only remember a field shared with the baseline. Always read its live value.
  let dirtyKey: Field<T> | undefined
  function edited(first = false) {
    const values = read()
    const saved = baseline.value
    const hint = first ? dirtyKey : undefined
    let checked: Field<T> | undefined
    if (hint !== undefined && Object.prototype.propertyIsEnumerable.call(values, hint)) {
      if (!Object.is(values[hint], saved[hint])) {
        // Plain model readers can rely on input events alone for invalidation.
        void revision.value
        return [hint]
      }
      // Do not evaluate a model getter twice when the edit was reverted.
      checked = hint
    }
    let pending: Set<string> | undefined
    for (const node of active()) (pending ??= new Set()).add(node.name)
    const result: Field<T>[] = []
    // Removing a field is an edit even when every remaining value matches.
    // Keep the ordinary fixed-shape path to one pass over the current keys.
    const keys = Object.keys(values) as Field<T>[]
    let shared = keys.length
    for (const key of keys) {
      const value = key === checked ? saved[key] : values[key]
      const changed = !Object.is(value, saved[key])
      const added = (changed || value === undefined) && !Object.hasOwn(saved, key)
      if (added) shared--
      if (added || pending?.has(key) || changed) {
        result.push(key)
        if (first) {
          if (changed && !added) dirtyKey = key
          return result
        }
      }
    }
    if (shared < savedKeys.length) {
      for (const key of savedKeys) {
        // Match Object.keys and snapshots when a field becomes non-enumerable.
        if (Object.prototype.propertyIsEnumerable.call(values, key)) continue
        result.push(key)
        if (first) break
      }
    }
    return result
  }
  function valid() {
    for (const node of active()) if (edits.get(node)?.composing) return false
    return validity() && !messages.size
  }
  function validate() {
    return !!form && settle(form) && !messages.size
  }

  // Out-of-order completions and saves finishing after a reset must not move
  // the accepted baseline back. A snapshot can be collected by its caller.
  const tickets = new WeakMap<object, number>()
  let issued = 0
  let accepted = 0
  function reset() {
    accepted = ++issued
    revokeFormSave(state)
    messages.clear()
    const values = { ...baseline.value }
    const observe = resetReads.get(reset)
    if (observe) observe(values, () => restore(values))
    else restore(values)
    if (form) for (const node of Array.from(controlsOf(form))) edits.get(node)?.reset()
    refresh()
    flushSync()
  }
  const state: FormState<T> = {
    ref(node) {
      if (form || changes.has(node)) throw new Error('BingoX: form state already attached')
      form = node
      // Computed readers inside the input handler must see cleared messages
      // and the current native state before the next effect flush.
      changes.set(node, (name) => {
        if (name !== undefined) messages.delete(name as Field<T>)
        refresh()
      })
      const doc = Object.getOwnPropertyDescriptor(
        window.Node.prototype,
        'ownerDocument',
      )!.get!.call(node) as Document
      listen(node, 'input', fieldEdit)
      listen(node, 'change', fieldEdit)
      // Native validity is stored on the DOM. The model subscription schedules
      // readers behind ordinary value bindings, even for a preceding button.
      effect(() => {
        // A reader may return a reactive record or store by reference.
        // Subscribe to its fields as well as the call that returned it.
        if (watchValidity.value) Object.values(read())
        refresh()
      })
      watchFields(node, doc, refresh, () => serial)
      listen(node, 'submit', (event) =>
        guardSubmit(event, () => settle(node, event) && !messages.size),
      )
      listen(node, 'reset', (event) => {
        event.preventDefault()
        reset()
      })
      onCleanup(() => {
        form = undefined
        changes.delete(node)
        messages.clear()
        accepted = ++issued
        revokeFormSave(state)
        refresh()
      })
    },
    get dirty() {
      return edited(true).length > 0
    },
    get edited() {
      return edited()
    },
    get pending() {
      for (const node of active()) {
        const edit = edits.get(node)!
        if (edit.composing || edit.pending) return true
      }
      return false
    },
    get valid() {
      return valid()
    },
    get errors() {
      const errors: Partial<Record<Field<T>, string>> = Object.create(null)
      validity(errors)
      for (const [key, value] of messages) errors[key] = value
      return errors
    },
    setError(key, message) {
      if (message) messages.set(key, message)
      else messages.delete(key)
      refresh()
    },
    validate,
    snapshot() {
      const values = Object.freeze({ ...read() })
      tickets.set(values, ++issued)
      return values
    },
    markSaved(values) {
      const ticket = tickets.get(values)
      if (!ticket) throw new TypeError('BingoX: markSaved expects a snapshot from this form')
      if (ticket <= accepted) return
      accepted = ticket
      formRebases.delete(state)
      revokeFormSave(state)
      dirtyKey = undefined
      savedKeys = Object.keys(values) as Field<T>[]
      baseline.value = { ...values }
    },
    reset,
  }
  if (initial === undefined) {
    formRebases.set(state, () => {
      const ticket = accepted
      const before = { ...read() }
      let direct: T | undefined
      return (original) => {
        if (typeof original !== 'function') {
          // A setter can synchronously edit siblings. Only keep the named
          // accessor's own transition when a form reads its raw value.
          const current = { ...read() }
          for (const [name, reset] of original) {
            const key = name as Field<T>
            if (
              reset &&
              Object.hasOwn(before, key) &&
              Object.hasOwn(current, key) &&
              Object.is(before[key], reset.previous) &&
              Object.is(current[key], reset.value)
            ) {
              // A matching reader can be an alias for a different field, or
              // a projection such as trim() that happens to preserve the value.
              // Only accept the latter if reset used this key for the adapter.
              if (reset.project) {
                const projected = reset.project(() => ({ ...read() }))
                if (
                  (Object.keys(current) as Field<T>[]).some(
                    (other) =>
                      other !== key &&
                      Object.is(current[other], reset.previous) &&
                      Object.is(projected[other], reset.value),
                  ) &&
                  !reset.direct
                )
                  continue
              }
              direct ??= {} as T
              Object.defineProperty(direct, key, Object.getOwnPropertyDescriptor(current, key)!)
            }
          }
          return
        }
        // A conditional child may have already mounted during reset, or a
        // running effect may still be waiting for it. Only values changed by
        // discarding the original fields can correct the implicit defaults.
        const after = { ...read() }
        if (accepted !== ticket) return
        const saved = baseline.value
        const same = (key: Field<T>, values: T) =>
          Object.hasOwn(values, key) === Object.hasOwn(before, key) &&
          Object.is(before[key], values[key])
        let next: T | undefined
        let current: T | undefined
        for (const key of Object.keys({ ...before, ...direct, ...after }) as Field<T>[]) {
          if (!same(key, saved)) continue
          const source = direct && Object.hasOwn(direct, key) ? direct : after
          if (source === after) {
            if (same(key, after)) continue
            // A store proxy or a plain property may change outside the cells
            // captured at reset. Replay the old inputs before adopting a change.
            current ??= original(() => ({ ...read() }))
            if (accepted !== ticket) return
            if (!same(key, current)) continue
          }
          next ??= { ...saved }
          const property = Object.getOwnPropertyDescriptor(source, key)
          if (property) Object.defineProperty(next, key, property)
          else delete next[key]
        }
        if (next) {
          dirtyKey = undefined
          savedKeys = Object.keys(next) as Field<T>[]
          baseline.value = next
        }
      }
    })
  }
  formTickets.set(state, (snapshot) => (tickets.get(snapshot) ?? 0) > accepted)
  return state
}

// Delayed and composing controls must distinguish records with the same value.
// Do not add routing metadata to ordinary signals or their public interface.
const bindingRevision = new WeakMap<object, () => number>()

/** A writable view of one component model. Ownership is fixed during setup. */
export interface ComponentModel<T> {
  value: T
  readonly controlled: boolean
  reset(): void
}

type DefaultKey<K extends string> = `default${Capitalize<K>}`
type ModelOptions<T> = { defaultValue?: T; key?: () => unknown }
type FieldValue<P, K extends string> = P[K extends keyof P ? K : DefaultKey<K> & keyof P]
type ModelValue<P, K extends string> = Exclude<FieldValue<P, K>, undefined>
type ModelPropsFor<P, K extends string> = {
  [F in `onUpdate${Capitalize<K>}`]?: (value: ModelValue<P, K>) => void
} & { [F in DefaultKey<K>]?: ModelValue<P, K> }
type ModelKey<P, K extends string> = K &
  (K extends keyof P ? unknown : DefaultKey<K> extends keyof P ? unknown : never)

/** Bridge a component's value/defaultValue/onUpdateValue contract to native controls. */
export function useModel<P extends object, K extends string>(
  props: P & ModelPropsFor<NoInfer<P>, K>,
  name: ModelKey<P, K>,
  options: ModelOptions<ModelValue<P, K>> & { defaultValue: ModelValue<P, K> },
): ComponentModel<ModelValue<P, K>>
export function useModel<P extends object, K extends string>(
  props: P & ModelPropsFor<NoInfer<P>, K>,
  name: ModelKey<P, K>,
  options?: ModelOptions<ModelValue<P, K>>,
): ComponentModel<FieldValue<P, K>>
export function useModel(
  props: Record<string, unknown>,
  name: string,
  options: ModelOptions<unknown> = {},
): ComponentModel<unknown> {
  if (
    !/^[a-z][\w$]*$/.test(name) ||
    /^(?:children$|ref$|key$|constructor$|prototype$|onUpdate[A-Z])/.test(name)
  )
    throw new TypeError('BingoX: invalid component model name')
  const suffix = name[0].toUpperCase() + name.slice(1)
  const controlled = Object.hasOwn(props, name)
  const changes = createDependency()
  // A callback may outlive a removed field. It must never reach the next page's listener.
  let active = true
  if (hasOwner())
    onCleanup(() => {
      active = false
    })
  const seed = () => {
    if (controlled) return options.defaultValue
    const initial = props['default' + suffix]
    return initial === undefined ? options.defaultValue : initial
  }
  let identity = options.key && untrack(options.key)
  let initial = untrack(seed)
  let local = initial
  let version = 0
  let switched: WeakSet<Event> | undefined
  // Check ownership at dispatch as well as on render. A pending edit can
  // settle before the next flush, with identical text on the replacement row.
  function revision() {
    if (options.key) {
      const key = options.key()
      if (!Object.is(identity, key)) {
        initial = local = untrack(seed)
        identity = key
        // Retain the initiating dispatch even if a capture listener flushes
        // a new field guard or dispatches a nested edit for the replacement.
        const event = typeof window !== 'undefined' && window.event
        if (event && event.eventPhase === 1 && event.type === 'change')
          (switched ??= new WeakSet()).add(event)
        version++
      }
    }
    return version
  }
  const model = {
    get controlled() {
      return controlled
    },
    get value() {
      changes.track()
      const generation = revision()
      const value = controlled ? props[name] : local
      const current = controlled && value === undefined ? initial : value
      if (options.key) {
        // Capture the rendered owner per control. A synchronous ancestor
        // listener can replace a record before the field receives the edit.
        const field = currentReaction()
        if (field instanceof ControlField)
          field.stale ??= (event?: Event) => {
            const replaced = revision() !== generation
            if (!event) return replaced
            if (switched?.delete(event) || replaced) return true
            // Shadow DOM can hide window.event. An unchanged selection is
            // not an edit, even when some selected options have not loaded.
            if (window.event !== event && Array.isArray(current)) {
              const selected = new Set(current)
              for (const option of (event.currentTarget as HTMLSelectElement).options)
                if (option.selected !== selected.has(option.value)) return false
              return true
            }
            return false
          }
      }
      return current
    },
    set value(next: unknown) {
      untrack(() => {
        if (!active || Object.is(next, model.value)) return
        if (!controlled) local = next
        try {
          const listener = props['onUpdate' + suffix]
          if (listener != null) {
            if (typeof listener !== 'function')
              throw new TypeError('BingoX: invalid model listener')
            listener(next)
          }
        } finally {
          // A rejected proposal may leave every parent dependency unchanged.
          // Re-read the authoritative value on the same flush as an accepted one.
          changes.notify()
        }
      })
    },
    reset() {
      if (!active) return
      untrack(revision)
      local = initial
      version++
      changes.notify()
    },
  }
  bindingRevision.set(model, revision)
  return model
}

type ParamValue = number | string | boolean
type QueryOptions = { mode?: 'history' | 'hash'; push?: boolean }

type QueryValue<T> = T extends number ? number : T extends boolean ? boolean : string
export function queryParam<T extends ParamValue>(
  _name: string,
  _initial: T,
  _options?: QueryOptions,
): QueryValue<T> {
  throw new Error('BingoX: use let field = queryParam(name, initial) in JSX')
}

// Match the macro's primitive type even when the initial value is a literal.
function queryCell<T extends ParamValue>(
  name: string,
  initial: T,
  options?: QueryOptions,
): Signal<QueryValue<T>>
function queryCell(
  name: string,
  initial: ParamValue,
  options: QueryOptions = {},
): Signal<ParamValue> {
  if (typeof window === 'undefined') return signal(initial)
  const hash = options.mode ? options.mode === 'hash' : location.hash.startsWith('#/')
  function params() {
    return new URLSearchParams(hash ? location.hash.split('?').slice(1).join('?') : location.search)
  }
  function current() {
    const text = params().get(name)
    if (text === null) return initial
    if (typeof initial === 'number')
      return text.trim() && Number.isFinite(Number(text)) ? Number(text) : initial
    if (typeof initial === 'boolean')
      return text === 'true' ? true : text === 'false' ? false : initial
    return text
  }
  const state = signal(current())
  const route = () => (hash ? location.hash.split('?')[0] || '#/' : location.pathname)
  let path = route()
  let revision = 0
  const changed = signal(0)
  let editingAt: string | undefined
  const sync = (event?: Event) => {
    // A fragment write may still have queued events when a newer edit is
    // awaiting approval. The router explicitly syncs on rejection, acceptance
    // and traversal to another entry with an identical URL.
    if ((event?.type === 'hashchange' || event?.type === 'popstate') && editingAt === location.href)
      return
    editingAt = undefined
    const next = route()
    if (path !== next || event?.type === 'popstate') {
      path = next
      changed.value = ++revision
    }
    state.value = current()
  }
  // pushState and replaceState do not emit native navigation events.
  const events = ['popstate', 'hashchange', 'bingox:query', 'bingox:location']
  for (const event of events) window.addEventListener(event, sync)
  let active = true
  onCleanup(() => {
    active = false
    for (const event of events) window.removeEventListener(event, sync)
  })
  const field = {
    get value() {
      return state.value
    },
    set value(next: ParamValue) {
      if (!active || (typeof next === 'number' && !Number.isFinite(next))) return
      const query = params()
      if (Object.is(state.value, next) && !(Object.is(initial, next) && query.has(name))) return
      if (Object.is(initial, next)) query.delete(name)
      else query.set(name, String(next))
      const url = new URL(location.href)
      if (hash) url.hash = route() + (query.size ? '?' + query : '')
      else url.search = query.toString()
      // Let a guarded router decide before touching the accepted history entry.
      // Set the originating model first so a synchronous rejection also
      // schedules the control to restore its last accepted text.
      const intent = new CustomEvent('bingox:query-intent', {
        detail: {
          mode: hash ? 'hash' : 'history',
          name,
          value: query.get(name),
          push: options.push === true,
        },
        cancelable: true,
      })
      state.value = next
      if (hash) editingAt = location.href
      if (!window.dispatchEvent(intent)) return
      // Unmanaged controls and earlier routers use the location event protocol.
      const original = location.href
      try {
        history.replaceState(history.state, '', url)
      } catch (error) {
        sync()
        throw error
      }
      // Queue a model check for the originating field before a synchronous
      // guard can restore the URL. Listener registration order must not
      // leave a rejected draft visible when the final model equals its start.
      sync()
      const edit = new CustomEvent('bingox:query', {
        detail: hash ? 'hash' : 'history',
        cancelable: options.push === true,
      })
      if (window.dispatchEvent(edit) && edit.cancelable && location.href === url.href) {
        // No router claimed the push. Preserve the original entry and host state.
        history.replaceState(history.state, '', original)
        history.pushState(history.state, '', url)
      }
    },
  }
  // A fragment write can be observed by blur before hashchange is delivered.
  bindingRevision.set(field, () => (route() === path ? changed.value : revision + 1))
  return field
}

queryParam.cell = queryCell

export {
  createNestedForm,
  type NestedFormOptions,
  type NestedFormState,
  type NestedSnapshot,
} from './nested-form.js'
