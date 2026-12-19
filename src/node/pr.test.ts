import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { isElastishotError } from '../core/errors.ts'
import { resolveConfig, validateConfig, type ElastishotConfig } from './config.ts'
import { prTargets, relativeServeDir, storageStateFor } from './pr.ts'

const config = (raw: ElastishotConfig) => resolveConfig(validateConfig(raw), '/project')
const urls = (raw: ElastishotConfig, origin = 'http://127.0.0.1:5001') => prTargets(config(raw), [], origin).map((t) => t.url)

test('baseUrl keeps its path on each side; relative and same-origin targets follow it', () => {
  const raw = { baseUrl: 'https://www.example.com/app/', targets: [{ name: 'home', url: './' },{ name: 'pricing', url: '/app/pricing' }, { name: 'abs', url: 'https://www.example.com/app/about' }] }
  assert.deepEqual(urls(raw), ['http://127.0.0.1:5001/app/', 'http://127.0.0.1:5001/app/pricing', 'http://127.0.0.1:5001/app/about'])
})

test('without baseUrl, the one origin the targets share is moved', () => {
  assert.deepEqual(urls({ targets: [{ name: 'a', url: 'http://127.0.0.1:4174/' }, { name: 'b', url: 'http://127.0.0.1:4174/#about' }] }), ['http://127.0.0.1:5001/', 'http://127.0.0.1:5001/#about'])
  assert.deepEqual(urls({ targets: [{ name: 'a', url: '/page/' }] }), ['http://127.0.0.1:5001/page/'])
})

test('a target on another origin is an error, with or without baseUrl', () => {
  const rejects = (raw: ElastishotConfig, re: RegExp) => assert.throws(() => urls(raw), (e: unknown) => isElastishotError(e, 'E_CONFIG') && re.test((e as Error).message))
  rejects({ targets: [{ name: 'a', url: 'https://a.test/' }, { name: 'b', url: 'https://b.test/' }] }, /every target on one origin/)
  rejects({ baseUrl: 'https://a.test/', targets: [{ name: 'b', url: 'https://b.test/' }] }, /target "b" is on https:\/\/b\.test, not https:\/\/a\.test/)
})

test('an absolute pr.serve.dir is read in each tree, relative to the config folder; one outside the repository is an error', async () => {
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'elastishot-serve-dir-')))
  try {
    const repo = path.join(tmp, 'repo')
    const site = path.join(repo, 'packages', 'site')
    await mkdir(path.join(site, 'dist'), { recursive: true })
    // A built folder that does not exist yet still maps: the build runs later.
    assert.equal(await relativeServeDir(path.join(site, 'dist'), site, repo), 'dist')
    assert.equal(await relativeServeDir(path.join(site, 'not-built-yet'), site, repo), 'not-built-yet')
    assert.equal(await relativeServeDir(path.join(repo, 'public'), site, repo), path.join('..', '..', 'public'))
    assert.equal(await relativeServeDir(site, site, repo), '.')
    assert.equal(await relativeServeDir('dist', site, repo), 'dist')
    assert.equal(await relativeServeDir(undefined, site, repo), undefined)
    await assert.rejects(relativeServeDir(path.join(tmp, 'elsewhere'), site, repo), (e: unknown) => isElastishotError(e, 'E_CONFIG') && /outside the repository/.test((e as Error).message))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('a storage state moves onto the side origin: the configured origin and this machine, with their cookies; other sites stay', async () => {
  const state = {
    cookies: [
      { name: 'sid', value: '1', domain: 'www.example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' as const },
      { name: 'pref', value: 'dark', domain: '.example.com', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const },
      { name: 'dev', value: 'x', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const },
      { name: 'idp', value: 'y', domain: 'accounts.example.org', path: '/', expires: -1, httpOnly: false, secure: true, sameSite: 'None' as const },
    ],
    origins: [
      { origin: 'https://www.example.com', localStorage: [{ name: 'session', value: 'yes' }, { name: 'theme', value: 'light' }] },
      { origin: 'http://localhost:5173', localStorage: [{ name: 'theme', value: 'dark' }] },
      { origin: 'https://accounts.example.org', localStorage: [{ name: 'idp', value: 'z' }] },
    ],
  }
  const moved = (await storageStateFor(state, 'https://www.example.com', 'http://127.0.0.1:5001'))!
  assert.deepEqual(moved.cookies.map((c) => `${c.name}@${c.domain}`), ['sid@127.0.0.1', 'pref@127.0.0.1', 'dev@127.0.0.1', 'idp@accounts.example.org'])
  assert.deepEqual(moved.origins, [
    { origin: 'http://127.0.0.1:5001', localStorage: [{ name: 'session', value: 'yes' }, { name: 'theme', value: 'dark' }] },
    { origin: 'https://accounts.example.org', localStorage: [{ name: 'idp', value: 'z' }] },
  ])
  // The input is not changed, and a file is read the same way.
  assert.equal(state.origins[0]!.origin, 'https://www.example.com')
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'elastishot-state-'))
  try {
    const file = path.join(tmp, 'state.json')
    await writeFile(file, JSON.stringify(state))
    assert.deepEqual(await storageStateFor(file, 'https://www.example.com', 'http://127.0.0.1:5001'), moved)
    await assert.rejects(storageStateFor(path.join(tmp, 'missing.json'), null, 'http://127.0.0.1:5001'), (e: unknown) => isElastishotError(e, 'E_CONFIG') && /cannot read capture\.storageState/.test((e as Error).message))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
  assert.equal(await storageStateFor(undefined, null, 'http://127.0.0.1:5001'), undefined)
})
