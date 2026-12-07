#!/usr/bin/env node
/**
 * 下载并校验固定版本的 RaTeX/Typst/Noto 字体。
 * 用法：node tools/rendering/fetch-assets.mjs [--rid win-x64] [--output .rendering-tools]
 * 仅使用 Node 标准库；下载内容不会进入 Git。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(await readFile(join(here, 'assets.json'), 'utf8'))
const args = process.argv.slice(2)
const rid = readArg('--rid') ?? currentRid()
const output = resolve(readArg('--output') ?? join(here, '.cache', rid))
const force = args.includes('--force')
const skipFonts = args.includes('--skip-fonts')
if (!manifest.ratex.targets[rid] || !manifest.typst.targets[rid]) {
  fail(`unsupported rid: ${rid}`)
}

await mkdir(output, { recursive: true })
const downloads = join(output, 'downloads')
const bin = join(output, 'bin')
const fonts = join(output, 'fonts')
await mkdir(downloads, { recursive: true })
await mkdir(bin, { recursive: true })

const components = [
  ['ratex', manifest.ratex],
  ['typst', manifest.typst],
]
for (const [name, component] of components) {
  const target = component.targets[rid]
  const url = `${component.repository}/releases/download/v${component.version}/${target.asset}`
  const archive = join(downloads, target.asset)
  await ensureDownload(url, archive, target.sha256)
  const extract = join(downloads, `${name}-${component.version}`)
  if (force) await rm(extract, { recursive: true, force: true })
  if (!await exists(join(extract, target.directory))) {
    await mkdir(extract, { recursive: true })
    await extractArchive(archive, extract)
  }
  const executable = await findFile(join(extract, target.directory), target.exe)
  if (!executable) fail(`${target.exe} missing from ${target.asset}`)
  const destination = join(bin, target.exe)
  if (force || !await sameFile(executable, destination)) await copyFile(executable, destination)
  if (process.platform !== 'win32') await chmod(destination, 0o755)
  console.log(`${name} ${component.version}: ${destination}`)
}

if (!skipFonts) {
  const byArchive = new Map()
  for (const font of manifest.fonts) {
    if (!byArchive.has(font.archive)) byArchive.set(font.archive, [])
    byArchive.get(font.archive).push(font)
  }
  for (const [archiveName, fontsInArchive] of byArchive) {
    const first = fontsInArchive[0]
    const archive = join(downloads, archiveName)
    await ensureDownload(first.url, archive, null)
    const extract = join(downloads, 'noto-sans-sc')
    if (!await exists(join(extract, 'LICENSE'))) {
      await mkdir(extract, { recursive: true })
      await extractArchive(archive, extract)
    }
    await mkdir(fonts, { recursive: true })
    for (const font of fontsInArchive) {
      const source = await findFile(extract, font.file)
      if (!source) fail(`${font.file} missing from ${archiveName}`)
      const actual = await sha256File(source)
      if (actual !== font.sha256) fail(`font hash mismatch: ${font.file}`)
      const destination = join(fonts, font.file)
      if (force || !await sameFile(source, destination)) await copyFile(source, destination)
      console.log(`font ${font.file}: ${actual}`)
    }
  }
}

await writeManifest()
console.log(`Rendering assets ready for ${rid} at ${output}`)

function readArg(name) {
  const index = args.indexOf(name)
  if (index < 0) return null
  const value = args[index + 1]
  if (!value || value.startsWith('--')) fail(`${name} requires a value`)
  return value
}

function currentRid() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  if (process.platform === 'win32') return `win-${arch}`
  if (process.platform === 'darwin') return `osx-${arch}`
  return `linux-${arch}`
}

async function ensureDownload(url, destination, expectedHash) {
  if (await exists(destination) && (!expectedHash || await sha256File(destination) === expectedHash)) return
  console.log(`downloading ${url}`)
  const temporary = `${destination}.part`
  await rm(temporary, { force: true })
  const response = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'qbank-rendering-build' } })
  if (!response.ok || !response.body) fail(`download failed (${response.status}): ${url}`)
  const { writeFile } = await import('node:fs/promises')
  const buffer = Buffer.from(await response.arrayBuffer())
  await writeFile(temporary, buffer)
  const actual = createHash('sha256').update(buffer).digest('hex')
  if (expectedHash && actual !== expectedHash) {
    await rm(temporary, { force: true })
    fail(`SHA-256 mismatch for ${url}: expected ${expectedHash}, got ${actual}`)
  }
  await rename(temporary, destination)
}

async function extractArchive(archive, destination) {
  // Ubuntu（CI）自带的是 GNU tar，不支持解 zip；Windows 的 bsdtar 才支持。
  if (archive.endsWith('.zip') && process.platform !== 'win32') {
    await run('unzip', ['-q', '-o', archive, '-d', destination])
    return
  }
  await run('tar', ['-xf', archive, '-C', destination])
}

function run(command, commandArgs) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, { stdio: 'inherit', windowsHide: true })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolvePromise() : reject(new Error(`${command} exited ${code}`)))
  })
}

async function findFile(root, name) {
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isFile() && entry.name === name) return path
    if (entry.isDirectory()) {
      const nested = await findFile(path, name)
      if (nested) return nested
    }
  }
  return null
}

async function sameFile(a, b) {
  if (!await exists(b)) return false
  const [left, right] = await Promise.all([stat(a), stat(b)])
  return left.size === right.size && await sha256File(a) === await sha256File(b)
}

async function sha256File(path) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    createReadStream(path).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolvePromise(hash.digest('hex')))
  })
}

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

async function writeManifest() {
  const result = {
    schemaVersion: 1,
    rid,
    ratex: manifest.ratex.version,
    typst: manifest.typst.version,
    fonts: manifest.fonts.map(font => ({ file: font.file, sha256: font.sha256, license: font.license })),
    binaries: [],
  }
  for (const name of ['render-svg.exe', 'render-svg', 'typst.exe', 'typst']) {
    const path = join(bin, name)
    if (await exists(path)) result.binaries.push({ file: name, sha256: await sha256File(path) })
  }
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(output, 'installed.json'), JSON.stringify(result, null, 2) + '\n')
}

function fail(message) {
  console.error(message)
  process.exit(1)
}
