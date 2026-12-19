/**
 * `elastishot pr`: the base commit and the working tree, each prepared and
 * served on this machine in the same run, so fonts and the browser are the
 * same on both sides and no baseline is ever committed.
 */
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { StorageState } from '../capture/index.ts'
import { ElastishotError } from '../core/errors.ts'
import { resolveTargets, type PrConfig, type PrSteps, type ResolvedConfig, type ResolvedTarget } from './config.ts'
import { addWorktree, chooseBase, gitIn, headState, removeWorktree, type BaseChoice } from './git.ts'
import { runStep } from './processes.ts'
import { startSide } from './serve.ts'
import { isHttpUrl, sharedOrigin, withOrigin } from './urls.ts'

/** Undo steps, run last-in-first-out when the run ends however it ends. */
export type Cleanup = () => Promise<void>

/**
 * The folder `pr.serve.dir` names, relative to the config folder, so that
 * each side reads it in its own tree. A JS config often writes it absolute
 * (`path.resolve(import.meta.dirname, 'dist')`): that path is in the working
 * tree, and served as it is, the base side would serve the head's build and
 * every page would pass. A folder outside the repository has no copy in the
 * base commit, so it is an error.
 */
export async function relativeServeDir(dir: string | undefined, configRoot: string, repoRoot: string): Promise<string | undefined> {
  if (dir === undefined || !path.isAbsolute(dir)) return dir
  // Real paths on every side: the folder may sit behind a symlink (/tmp on macOS).
  const real = await realpath(dir).catch(() => path.resolve(dir))
  const fromRepo = path.relative(await realpath(repoRoot).catch(() => path.resolve(repoRoot)), real)
  if (fromRepo === '..' || fromRepo.startsWith(`..${path.sep}`) || path.isAbsolute(fromRepo)) {
    throw new ElastishotError('E_CONFIG', `pr.serve.dir ${dir} is outside the repository, so the base commit has no copy of it; give a folder inside it, relative to the config file`)
  }
  return path.relative(await realpath(configRoot).catch(() => path.resolve(configRoot)), real) || '.'
}

/**
 * The targets with their URLs moved onto a side's origin. With baseUrl, its
 * origin is replaced and its path kept; without, the one origin all
 * absolute target URLs share is. A target on another origin is an error: pr
 * compares the project's own pages, and an external page compared with
 * itself would look exactly like a clean result.
 */
export function prTargets(config: ResolvedConfig, filter: string[], origin: string): ResolvedTarget[] {
  const absolute = config.targets.map((t) => t.url).filter(isHttpUrl)
  const from = configuredOrigin(config)
  if (!config.baseUrl && absolute.length && !from) {
    throw new ElastishotError('E_CONFIG', `pr needs every target on one origin, or baseUrl with relative target URLs; the targets use ${[...new Set(absolute.map((u) => new URL(u).origin))].join(', ')}`)
  }
  const baseUrl = config.baseUrl ? withOrigin(config.baseUrl, origin) : `${origin}/`
  return resolveTargets(config, filter, { baseUrl }).map((t) => {
    const configured = config.targets.find((c) => c.name === t.name)!.url
    if (!isHttpUrl(configured)) return t
    const own = new URL(configured).origin
    if (own !== from) throw new ElastishotError('E_CONFIG', `target "${t.name}" is on ${own}, not ${from}; pr compares the project's own pages (use compare for external ones)`)
    return { ...t, url: withOrigin(configured, origin) }
  })
}

/** The origin the configured targets are written for: baseUrl's, or the one all absolute target URLs share. */
export function configuredOrigin(config: ResolvedConfig): string | null {
  return config.baseUrl ? new URL(config.baseUrl).origin : sharedOrigin(config.targets.map((t) => t.url).filter(isHttpUrl))
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const isLoopbackHost = (host: string): boolean => LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost')

/**
 * A storage state for one side of a pr run. Playwright keeps localStorage per
 * exact origin, and pr serves each side on a port of its own, so state saved
 * against the configured origin, or against a dev server on this machine,
 * applied to neither side: both rendered the signed-out page, and the pair
 * passed. Its origins, and the cookies of their hosts, move onto the side's
 * origin. State for other sites (a sign-in provider) is left as it is.
 */
export async function storageStateFor(state: string | StorageState | undefined, from: string | null, origin: string): Promise<StorageState | undefined> {
  if (state === undefined) return undefined
  let raw: StorageState
  if (typeof state === 'string') {
    try {
      raw = JSON.parse(await readFile(state, 'utf8')) as StorageState
    } catch (cause) {
      throw new ElastishotError('E_CONFIG', `cannot read capture.storageState ${state}: ${(cause as Error).message}`, { cause })
    }
  } else raw = state
  const to = new URL(origin)
  const fromHost = from ? new URL(from).hostname : null
  const moves = (o: string): boolean => {
    try {
      const u = new URL(o)
      return u.origin === from || isLoopbackHost(u.hostname)
    } catch {
      return false
    }
  }
  // Two saved origins can land on the one side origin; their items merge, the later winning.
  const origins = new Map<string, StorageState['origins'][number]>()
  for (const entry of raw.origins ?? []) {
    const key = moves(entry.origin) ? to.origin : entry.origin
    const prior = origins.get(key)
    if (!prior) origins.set(key, { ...entry, origin: key, localStorage: [...entry.localStorage] })
    else for (const item of entry.localStorage) prior.localStorage = [...prior.localStorage.filter((i) => i.name !== item.name), item]
  }
  // A cookie set for the configured host, or for a parent domain of it, is sent to it.
  const domainMatches = (host: string): boolean => host === fromHost || (fromHost !== null && fromHost.endsWith(`.${host}`))
  const cookies = (raw.cookies ?? []).map((c) => {
    const host = c.domain.replace(/^\./, '')
    return domainMatches(host) || isLoopbackHost(host) ? { ...c, domain: to.hostname } : c
  })
  return { ...raw, cookies, origins: [...origins.values()] }
}

function stepsFor(spec: string | PrSteps | undefined, aString: 'base' | 'both'): { base?: string; head?: string } {
  if (!spec) return {}
  if (typeof spec === 'string') return aString === 'both' ? { base: spec, head: spec } : { base: spec }
  return { ...(spec.base ? { base: spec.base } : {}), ...(spec.head ? { head: spec.head } : {}) }
}

export interface OpenedSides {
  base: BaseChoice & { root: string; origin: string }
  head: { sha: string; dirty: boolean; root: string; origin: string }
  /** The temporary folder for the worktree and the base captures. */
  tmp: string
  /** Stop the base server once its captures are done. */
  stopBase(): Promise<void>
}

export interface OpenSidesOptions {
  /** The folder of the config, inside the repository; both trees are served from here. */
  configRoot: string
  pr: PrConfig
  base?: string
  keep?: boolean
  env?: Record<string, string | undefined>
  log: (line: string) => void
  signal?: AbortSignal
  /** Undo steps are appended here as they become needed. */
  cleanup: Cleanup[]
}

export async function openSides(o: OpenSidesOptions): Promise<OpenedSides> {
  const check = () => {
    if (o.signal?.aborted) throw new ElastishotError('E_ABORTED', 'interrupted')
  }
  const git = gitIn(o.configRoot)
  const top = path.resolve(await git(['rev-parse', '--show-toplevel']))
  // Settled before anything is checked out or built: an absolute dir is made
  // relative here, and one outside the repository fails at once.
  const serve = { ...o.pr.serve }
  if (serve.dir !== undefined) serve.dir = await relativeServeDir(serve.dir, o.configRoot, top)
  const base = await chooseBase(git, { ...(o.base ? { base: o.base } : {}), env: o.env ?? process.env })
  const head = await headState(git)
  o.log(`elastishot: comparing ${head.dirty ? 'the working tree' : `HEAD (${head.sha.slice(0, 7)})`} with ${base.ref} (${base.sha.slice(0, 7)}, ${base.rule})`)
  check()

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'elastishot-pr-'))
  o.cleanup.push(async () => {
    if (o.keep) o.log(`elastishot: kept ${tmp}`)
    else await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  // A worktree left by an interrupted run would block a new one of the same commit.
  await git(['worktree', 'prune']).catch(() => undefined)
  const worktree = path.join(tmp, 'base')
  await addWorktree(git, worktree, base.sha)
  o.cleanup.push(async () => {
    if (!o.keep) await removeWorktree(git, worktree)
  })
  // The config may live below the repository root, as in a monorepo package.
  // Real paths on both sides: git reports the resolved one, and a temporary
  // or home folder can sit behind a symlink (/tmp on macOS).
  const baseRoot = path.join(worktree, path.relative(await realpath(top), await realpath(o.configRoot)))

  const install = stepsFor(o.pr.install, 'base')
  const build = stepsFor(o.pr.build, 'both')
  const timeoutMs = o.pr.timeoutMs ?? 600_000
  for (const [side, root] of [['base', baseRoot], ['head', o.configRoot]] as const) {
    for (const [kind, command] of [['install', install[side]], ['build', build[side]]] as const) {
      if (!command) continue
      check()
      o.log(`[${side}] ${kind}: ${command}`)
      await runStep(command, { cwd: root, label: `${side} ${kind}`, log: o.log, timeoutMs, env: { ELASTISHOT_SIDE: side } })
    }
  }

  check()
  const baseServer = await startSide('base', baseRoot, serve, o.log)
  o.cleanup.push(() => baseServer.stop())
  check()
  const headServer = await startSide('head', o.configRoot, serve, o.log)
  o.cleanup.push(() => headServer.stop())
  return {
    base: { ...base, root: baseRoot, origin: baseServer.origin },
    head: { ...head, root: o.configRoot, origin: headServer.origin },
    tmp,
    stopBase: () => baseServer.stop(),
  }
}
