import { cp, readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, basename, dirname, join } from 'node:path'

export async function run(create) {
  const command = process.argv[2]
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    console.log(
      [
        'Usage: create-bingox [directory] [--template default|large|seo]',
        '       create-bingox doctor [project]',
        '       create-bingox upgrade [project] [--dry-run | --apply]',
      ].join('\n'),
    )
    return
  }
  if (command === 'doctor' || command === 'upgrade') {
    const { maintain } = await import('./upgrade.mjs')
    // Generate outside the user's project. The source and prebuilt CLIs must
    // inspect exactly the same packages they would create for a new app.
    const root = await mkdtemp(join(tmpdir(), 'bingox-inspect-'))
    try {
      const snapshot = join(root, 'template')
      await create(snapshot, 'template')
      maintain(command, process.argv.slice(3), snapshot)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
    return
  }
  const { target, name, template } = await destination()
  await create(target, name, template)
  // The release builder and upgrade inspector keep all variants in the snapshot.
  if (name !== 'template' || template !== 'default') {
    if (template !== 'default')
      await cp(join(target, template), target, { recursive: true, force: true })
    for (const variant of ['large', 'seo'])
      await rm(join(target, variant), { recursive: true, force: true })
    if (template === 'seo') {
      const file = join(target, 'package.json')
      const app = JSON.parse(await readFile(file, 'utf8'))
      app.dependencies['@bingox/head'] = 'file:vendor/head'
      await writeFile(file, JSON.stringify(app, null, 2) + '\n')
    } else {
      await rm(join(target, 'vendor/head'), { recursive: true, force: true })
    }
  }
  finish(target, template)
}

// Reserve the final directory in one operation. Never merge a template into an existing project.
async function destination() {
  const args = process.argv.slice(2)
  let template = 'default'
  let targetArg
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--template') {
      template = args[++index] ?? ''
    } else if (arg.startsWith('--template=')) {
      template = arg.slice('--template='.length)
    } else if (!arg.startsWith('-') && targetArg === undefined) {
      targetArg = arg
    }
  }
  if (!['default', 'large', 'seo'].includes(template))
    throw new Error('BingoX: Unknown template. Use "default", "large" or "seo".')
  const target = resolve(targetArg || 'my-bingox-app')
  const name = basename(target)
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || name.length > 214 || name === 'node_modules') {
    throw new Error('BingoX: Use a valid lowercase package name for the project directory.')
  }
  await mkdir(dirname(target), { recursive: true })
  try {
    await mkdir(target)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error(
      'BingoX: The directory already exists. Choose a new directory. No files were changed.',
    )
  }
  await writeFile(join(target, '.gitignore'), 'node_modules/\ndist/\n*.local\n')
  return { target, name, template }
}

function finish(target, template) {
  console.log(
    'Created a BingoX ' +
      (template === 'default' ? '' : template + ' ') +
      'app in ' +
      target +
      '\n\n  cd ' +
      JSON.stringify(target) +
      '\n  npm install\n  npm run dev\n',
  )
}
