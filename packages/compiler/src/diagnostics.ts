import type { NodePath } from '@babel/core'

// Keep the identifier independent of the human message and Babel's formatted code frame.
const rules = {
  BINGO_ACTION: [
    'invalid or competing button action',
    'Pass an action handle in braces without onClick or aria-busy.',
  ],
  BINGO_PASSWORD_STATE: [
    'password inputs cannot bind to remember or queryParam state',
    'Bind the password to a separate local let and keep it out of storage and URLs.',
  ],
  BINGO_STATE_MACRO: [
    'invalid state declaration',
    'Use let for remember and queryParam, and const for aggregates with an array and selector.',
  ],
  BINGO_DERIVED_WRITE: [
    'derived values are read-only',
    'Update the source state used in the calculation.',
  ],
  BINGO_DESTRUCTURE: [
    'assign reactive variables individually',
    'Destructure into temporary names, then assign each reactive variable separately.',
  ],
  BINGO_TAG: [
    'invalid tag name',
    'Use an HTML tag or a component name such as Panel instead of a namespaced JSX tag.',
  ],
  BINGO_SPREAD: [
    'use explicit JSX attributes for unknown spread keys or conflicting owners',
    'Use a flat object literal, a known const object or component rest props. Pass reserved fields and bindings explicitly, such as title={props.title}.',
  ],
  BINGO_ATTRIBUTE: [
    'missing attribute expression',
    'Supply a non-empty JSX expression such as title={name}, or omit the attribute.',
  ],
  BINGO_EVENT: [
    'pass a function using onClick={handler} or another camelCase event',
    'Use a camelCase event name and pass a function in braces, such as onClick={save}.',
  ],
  BINGO_REF: [
    'ref expects a callback',
    'Pass a callback in braces, for example ref={node => node.focus()}.',
  ],
  BINGO_BINDING: [
    'bind:value / bind:checked requires a component let or a writable signal.value',
    'Use bind:value or bind:checked with a component-level let or a writable property.',
  ],
  BINGO_COMPONENT_BINDING: [
    'a component binding requires a writable target and an unambiguous prop pair',
    'Use bind:value={state} with a component let, signal.value or writable field. Omit competing value and onUpdateValue props. Use a lower camel case prop name.',
  ],
  BINGO_FORM_BINDING: [
    'incompatible form control or competing value bindings',
    'Use bind:values on <select multiple> or bind:committed on a text input or textarea. Use one binding without a separate value or checked attribute.',
  ],
  BINGO_CONTEXT_READ: [
    'context consumers are read-only',
    'Use const value = Token.use() in component setup. To request a change, capture Token.useSetter() from a provider with an update callback.',
  ],
  BINGO_COMMUNICATION: [
    'component macros need a component and a valid argument',
    'Use emit(event, ...args) or expose(handle) inside a component. Use a plain props parameter for complex destructuring or nonliteral defaults.',
  ],
  BINGO_EXPOSE: [
    'expose needs a single top-level call',
    'Call expose(handle) once during component setup, outside callbacks and branches.',
  ],
  BINGO_PROP_BINDING: [
    'component props are read-only',
    'Pass an update callback or bind to local writable state instead.',
  ],
  BINGO_DERIVED_BINDING: [
    'cannot bind to a derived value',
    'Bind the input to writable source state, or use value={total} for a one-way display.',
  ],
  BINGO_CHILD: [
    'unsupported JSX child',
    'Put the child expression in braces, for example {items} instead of {...items}.',
  ],
} as const

type Rule = keyof typeof rules
export interface CompilerDiagnostic {
  code: Rule | 'BINGO_SYNTAX' | 'BINGO_COMPILE' | 'BINGO_KEYED_MAP' | 'BINGO_REACTIVE_CLONE'
  message: string
  hint: string
  filename: string
  /** Babel source coordinates use one-based lines and zero-based columns. */
  line?: number
  column?: number
}

const rule = Symbol('BingoX compiler rule')
type Failure = Error & {
  [rule]?: Rule
  code?: string
  reasonCode?: string
  loc?: { line: number; column: number }
  diagnostic?: CompilerDiagnostic
}

export function compilerError(path: NodePath, code: Rule) {
  const error: Failure = path.buildCodeFrameError('BingoX: ' + rules[code][0])
  error[rule] = code
  const start = path.node.loc?.start
  if (start) error.loc = { line: start.line, column: start.column }
  return error
}

/** Return a JSON-safe report without a stack trace, code frame or source text. */
export function toDiagnostic(error: unknown, filename?: string): CompilerDiagnostic {
  const failure = error as Failure | null
  if (failure?.diagnostic) {
    return { ...failure.diagnostic, ...(filename === undefined ? {} : { filename }) }
  }
  const parse = failure?.code === 'BABEL_PARSE_ERROR'
  const key =
    failure?.[rule] ??
    (parse && failure?.reasonCode === 'AttributeIsEmpty' ? 'BINGO_ATTRIBUTE' : undefined)
  const loc = failure?.loc
  const file = filename ?? failure?.diagnostic?.filename ?? 'Component.tsx'
  const header =
    typeof failure?.message === 'string'
      ? failure.message.split(/\r?\n/, 1)[0]
      : 'Compilation failed'
  const [message, hint] = key
    ? rules[key]
    : parse
      ? [
          header.replace(/^.*?: /, '').replace(/ \(\d+:\d+\)$/, ''),
          /jsx|closingtag/i.test(failure?.reasonCode ?? '')
            ? 'Check the opening and closing JSX tags and the braces around child expressions.'
            : 'Check the reported token and the preceding expression for missing delimiters or values.',
        ]
      : [
          header,
          'Inspect the original compiler error and check the input and plugin configuration.',
        ]
  return {
    code: key ?? (parse ? 'BINGO_SYNTAX' : 'BINGO_COMPILE'),
    message,
    hint,
    filename: file,
    ...(loc && Number.isInteger(loc.line) && Number.isInteger(loc.column)
      ? { line: loc.line, column: loc.column }
      : {}),
  }
}

// Keep the original Error object, including its stack, Babel code, location and code frame.
export function withDiagnostic(error: unknown, filename: string) {
  const diagnostic = toDiagnostic(error, filename)
  if (error && typeof error === 'object' && Object.isExtensible(error))
    return Object.assign(error, { diagnostic })
  return Object.assign(new Error(diagnostic.message, { cause: error }), { diagnostic })
}
