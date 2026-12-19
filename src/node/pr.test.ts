import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { isElastishotError } from '../core/errors.ts'
import { resolveConfig, validateConfig, type ElastishotConfig } from './config.ts'
import { prTargets, relativeServeDir } from './pr.ts'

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
