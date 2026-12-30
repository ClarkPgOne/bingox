import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { baselines } from './upgrade-baselines.mjs'

export function verifyBuildVersion(version, final = false) {
  assert.match(version, /^\d+\.\d+\.\d+(?:-(?:dev|rc)\.\d+)?$/)
  if (final) assert.ok(!version.includes('-'), 'Final release requires a stable version')
}

// During development the last verified starter is still the registry target.
// At release time all public installation instructions must move together.
export function verifyRegistryDocs(version, read) {
  const published = version.includes('-') ? Object.keys(baselines).at(-1) : version
  verifyBuildVersion(published, true)
  assert.ok(
    read('docs/api.md').includes('[BingoX ' + published + '](release.md)'),
    'API stable version',
  )
  assert.equal(
    read('llms.txt').split(/\r?\n/, 1)[0],
    '# BingoX ' + published,
    'AI reference version',
  )
  for (const file of [
    'README.md',
    'packages/core/README.md',
    'packages/create-bingox/README.md',
    'docs/getting-started.md',
    'docs/large-projects.md',
    'docs/release.md',
    'docs/starter-upgrade.md',
    'llms.txt',
  ]) {
    const current = read(file).split(/^## Earlier releases$/m, 1)[0]
    const pins = current.matchAll(/(?:npm (?:create|install) bingox|npx create-bingox)@([\w.+-]+)/g)
    assert.deepEqual(
      [...new Set(Array.from(pins, (match) => match[1]))],
      [published],
      file + ' registry commands',
    )
  }
}

// Match the entire release token, including a possible prerelease suffix.
// Historical releases can use a linked heading such as [BingoX 1.0.0](...).
export function verifyChangelog(text, version) {
  const heading = text.split(/\r?\n/).find((line) => line.startsWith('## '))
  const token = heading?.match(/^## (?:\[?BingoX )?([^\s\]]+)(?=\]|\s|$)/)?.[1]
  assert.equal(token, version, 'Latest changelog version')
  if (!version.includes('-'))
    assert.doesNotMatch(heading, /\b(?:candidate|pre-?release|rc)\b/i, 'Final changelog heading')
}

export const unpack = (file, path) =>
  execFileSync('tar', ['-xzOf', file, path], { maxBuffer: 16 * 1024 * 1024 })

function starterFiles(archive) {
  const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(
      (path) =>
        path &&
        !path.endsWith('/') &&
        !['package/package.json', 'package/README.md'].includes(path),
    )
    .sort()
  for (const required of [
    'package/index.mjs',
    'package/destination.mjs',
    'package/template/package.json',
  ]) {
    assert.ok(files.includes(required), required + ' missing from ' + archive)
  }
  return files
}

export function verifyStarters(npm, offline) {
  const paths = starterFiles(npm)
  assert.deepEqual(paths, starterFiles(offline), 'Starter file inventories differ')
  for (const path of paths) {
    assert.ok(
      unpack(npm, path).equals(unpack(offline, path)),
      path + ' differs across distributions',
    )
  }
}

// Only publish the completed build. An incremental copy would ship retired pages and assets.
export async function buildSite(dist, generate) {
  await mkdir(dist, { recursive: true })
  const staging = await mkdtemp(join(dist, '.site-'))
  const target = join(dist, 'site')
  try {
    await generate(staging)
    await rm(target, { recursive: true, force: true })
    await rename(staging, target)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
