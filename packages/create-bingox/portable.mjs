#!/usr/bin/env node
import { cp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from './destination.mjs'

// The release archive carries a prebuilt snapshot. Creating a project needs no registry.
await run(async (target, name, template) => {
  await cp(new URL('./template/', import.meta.url), target, {
    recursive: true,
    force: false,
  })
  if (template === 'large') {
    await cp(join(target, 'large'), target, { recursive: true, force: true })
    await rm(join(target, 'large'), { recursive: true, force: true })
  } else if (name !== 'template') {
    await rm(join(target, 'large'), { recursive: true, force: true })
  }
  const file = join(target, 'package.json')
  const app = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...app, name }, null, 2) + '\n')
})
