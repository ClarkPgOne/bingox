// Compare the framework's two metadata entry points with the UI's independent public catalog.
import assert from 'node:assert/strict'
import { relative, resolve } from 'node:path'
import { describeComponents } from '@bingox/compiler'
import { createBingoLanguageService } from '@bingox/language-service'
import ts from 'typescript'

function inspect(ui) {
  const config = ts.readConfigFile(resolve(ui, 'tsconfig.lib.json'), ts.sys.readFile)
  assert(!config.error, 'Cannot read tsconfig.lib.json')
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ui)
  assert.deepEqual(
    parsed.errors.map((error) => error.code),
    [],
  )
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const texts = parsed.fileNames.map((file) => [file, program.getSourceFile(file).text])
  const service = createBingoLanguageService(...texts[0], {
    currentDirectory: ui,
    compilerOptions: parsed.options,
    files: Object.fromEntries(texts),
  })
  const project = { ts, program }
  const descriptions = []

  try {
    for (const current of [program, service.languageService.getProgram()]) {
      assert.deepEqual(
        ts.getPreEmitDiagnostics(current).map((d) => d.code),
        [],
        'UI type errors',
      )
    }
    for (const [filename, source] of texts.filter(([file]) => file.endsWith('.tsx'))) {
      const options = { filename, project, communication: true }
      const items = describeComponents(source, options)
      assert.deepEqual(items, service.getComponentDescriptions(filename), relative(ui, filename))
      descriptions.push(...items)
    }
  } finally {
    service.dispose()
  }

  return descriptions
}

function checkValue(item) {
  const count = ['Select', 'TreeSelect', 'UserPicker'].includes(item.name) ? 4 : 2
  assert.equal(item.branches?.length, count, item.name)
  for (const prop of item.props) {
    assert.equal(
      prop.required,
      item.branches.every((b) => b.some((p) => p.name === prop.name && p.required)),
      item.name + '.' + prop.name,
    )
  }
  const value = item.communication.modelDetails.find((m) => m.name === 'value')
  assert.equal(value?.branches.length, count / 2, item.name + '.value')
  for (const [index, props] of item.branches.entries()) {
    const bound = value.branches.includes(index)
    const field = props.find((p) => p.name === 'value')
    const listener = props.find((p) => p.name === 'onUpdateValue')
    const fallback = props.find((p) => p.name === 'defaultValue')
    assert.equal(field.required, bound)
    assert.equal(listener.required, bound)
    assert.equal(fallback.required, false)
    const event = item.communication.eventSignatures.find(
      (e) => e.listener === 'onUpdateValue' && e.branch === index,
    )
    assert.equal(event.parameters.length, 1)
    const payload = event.parameters[0].type
    assert.equal(bound ? field.type : fallback.type.replace(/ \| undefined$/, ''), payload)
    assert.equal(bound ? fallback.type : field.type, 'undefined')
    if (count === 4)
      assert.equal(
        payload,
        props.find((p) => p.name === 'multiple').required ? 'string[]' : 'string',
      )
  }
}

// Only the pinned version has a closed set of exports. Newer UI checkouts can
// export helpers and components that do not yet have their own catalog page.
export function checkUiMetadata(ui, catalog) {
  const descriptions = inspect(ui)
  const named = new Map(descriptions.map((item) => [item.name, item]))
  const published = catalog.components.map(({ name }) => name)
  assert.equal(new Set(published).size, published.length, 'Duplicate UI catalog entry')
  assert.equal(named.size, descriptions.length, 'Duplicate component metadata')
  const pinned = catalog.version === '0.1.0'
  if (pinned) {
    assert.equal(published.length, 95)
    assert.deepEqual([...named.keys()].sort(), published.sort())
  }

  let values = 0
  let models = 0
  for (const { name, params } of catalog.components) {
    const item = named.get(name)
    assert(item?.props?.length, 'Missing props for ' + name)
    const fields = new Set(params.map((p) => p.name))
    for (const param of params) {
      const key = name + '.' + param.name
      assert.equal(item.props.find((p) => p.name === param.name)?.required, param.required, key)
    }
    // Infer expected update pairs from the UI generator's TypeScript output.
    const expected = [...fields]
      .filter((field) => fields.has('onUpdate' + field[0].toUpperCase() + field.slice(1)))
      .sort()
    const { models: actual, modelDetails } = item.communication
    assert.deepEqual([...actual].sort(), expected, name)
    assert.deepEqual(modelDetails.map((m) => m.name).sort(), expected, name)
    for (const model of modelDetails)
      assert.equal(model.origin, 'inferred', name + '.' + model.name)
    models += expected.length
    if (expected.includes('value')) {
      checkValue(item)
      values++
    }
  }
  const defaults = Object.fromEntries(
    published
      .map((name) => named.get(name))
      .flatMap((item) =>
        item.props
          .filter((p) => p.defaultValue !== undefined)
          .map((p) => [item.name + '.' + p.name, p.defaultValue]),
      ),
  )
  assert.equal(defaults['Input.defaultValue'], "''")
  assert.equal(defaults['Checkbox.defaultValue'], 'false')
  assert.equal(defaults['Pagination.defaultValue'], '1')
  assert.equal(defaults['Select.defaultValue'], undefined)

  const staticDefaults = Object.keys(defaults).length
  if (pinned) {
    assert.equal(values, 32)
    assert.equal(models, 38)
    assert.equal(staticDefaults, 27)
  } else if (['0.5.2-dev.8.8', '0.5.2-dev.8.9'].includes(catalog.version)) {
    assert.deepEqual(
      [published.length, descriptions.length, values, models - values, staticDefaults],
      [119, 122, 44, 7, 15],
      'UI preview API inventory changed',
    )
  } else {
    assert.ok(values >= 32 && models - values >= 6, 'UI model coverage dropped')
  }
  console.log(
    'UI metadata',
    catalog.version,
    published.length,
    'catalog entries,',
    descriptions.length,
    'exports,',
    values,
    'value models,',
    models - values,
    'named models,',
    staticDefaults,
    'static defaults, compiler and language service agree',
  )
}
