import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { main, pairLine, type CliIo } from './main.ts'

let tmp = ''
before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'elastishot-cli-'))
})
after(() => rm(tmp, { recursive: true, force: true }))

function io(cwd = tmp): CliIo & { out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { cwd, out, err, stdout: (l) => out.push(l), stderr: (l) => err.push(l) }
}

const fixtures = path.resolve('test/fixtures/images')
const exists = (p: string) => access(p).then(() => true, () => false)

// The committed fixture PNGs are inputs to the tests below, to the engine
// tier and to acceptance scenario A6, and `npm run fixtures` writes new ones
// without staging them. This is the first tier CI runs, so a fixture that was
// generated and never committed fails here, by name, instead of surfacing as
// an unreadable file four tiers later.
test('every fixture case in the manifest has its PNG on disk', async () => {
  const manifest = JSON.parse(await readFile(path.join(fixtures, 'manifest.json'), 'utf8')) as { cases: Record<string, { file: string }> }
  const cases = Object.entries(manifest.cases)
  assert.ok(cases.length > 0, 'the fixture manifest lists no cases')
  const missing: string[] = []
  for (const [name, c] of cases) if (!(await exists(path.join(fixtures, c.file)))) missing.push(`${name} -> ${c.file}`)
  assert.deepEqual(missing, [], `fixtures named in test/fixtures/images/manifest.json are not on disk: run npm run fixtures, and git add the new PNGs\n  ${missing.join('\n  ')}`)
})

test('help, version and usage errors', async () => {
  const h = io()
  assert.equal(await main(['--help'], h), 0)
  assert.match(h.out.join('\n'), /^Usage: elastishot <command>/)
  const v = io()
  assert.equal(await main(['-v'], v), 0)
  assert.match(v.out[0]!, /^\d+\.\d+\.\d+/)
  const none = io()
  assert.equal(await main([], none), 2)
  const bad = io()
  assert.equal(await main(['compare', 'a', 'b', '--nope'], bad), 2)
  assert.match(bad.err[0]!, /nope/)
  const few = io()
  assert.equal(await main(['compare', 'only-one'], few), 2)
  assert.match(few.err[0]!, /exactly two sides/)
  const missing = io()
  assert.equal(await main(['compare', path.join(tmp, 'nope.png'), path.join(tmp, 'nope2.png')], missing), 2)
  assert.match(missing.err[0]!, /no such file/)
})

test('compare two images: run folder, report files and exit code 1', async () => {
  const out = path.join(tmp, 'run-collapsed')
  const c = io()
  const code = await main(['compare', path.join(fixtures, 'base.png'), path.join(fixtures, 'collapsed.png'), '--out', out, '--name', 'collapsed'], c)
  assert.equal(code, 1, c.err.join('\n'))
  assert.match(c.out[0]!, /^FAIL collapsed\s+score \d+\.\d%\s+\+\d -\d ~\d >\d/)
  assert.match(c.out.at(-2)!, /1 pair: 0 passed, 1 failed, 0 new, 0 errors/)
  assert.match(c.out.at(-1)!, /report: .*run-collapsed\/index\.html/)
  for (const f of ['report.json', 'index.html', 'pairs/collapsed/report.html', 'pairs/collapsed/baseline.png', 'pairs/collapsed/candidate.png', 'pairs/collapsed/diff.png', 'pairs/collapsed/result.json']) {
    assert.ok(await exists(path.join(out, f)), `missing ${f}`)
  }
  const report = JSON.parse(await readFile(path.join(out, 'report.json'), 'utf8'))
  assert.equal(report.schema, 'elastishot.report/1')
  assert.equal(report.pairs[0].status, 'failed')
  assert.ok(report.pairs[0].summary.counts.removed >= 1)
  assert.equal(report.pairs[0].locators.coverage, 'none')
  const html = await readFile(path.join(out, 'pairs/collapsed/report.html'), 'utf8')
  assert.match(html, /<elastishot-viewer baseline-src="baseline\.png" candidate-src="candidate\.png" diff-src="diff\.png" warped-src="warped\.png"/)
  assert.match(html, /customElements\.define|class \w+ extends HTMLElement/)
  assert.ok(await exists(path.join(tmp, '.elastishot', 'runs', 'latest')))
})

test('identical images pass with exit 0, --json prints one object, --quiet prints one line', async () => {
  const j = io()
  const code = await main(['compare', path.join(fixtures, 'base.png'), path.join(fixtures, 'base.png'), '--out', path.join(tmp, 'run-same'), '--json'], j)
  assert.equal(code, 0)
  assert.equal(j.out.length, 1)
  const report = JSON.parse(j.out[0]!)
  assert.equal(report.totals.passed, 1)
  const q = io()
  assert.equal(await main(['compare', path.join(fixtures, 'base.png'), path.join(fixtures, 'shifted.png'), '--out', path.join(tmp, 'run-shift'), '--quiet'], q), 0)
  assert.equal(q.out.length, 1)
  assert.match(q.out[0]!, /1 passed/)
})

test('--fail-on none and a low threshold let differences pass; --single-file inlines images', async () => {
  const c = io()
  const out = path.join(tmp, 'run-lenient')
  const code = await main(['compare', path.join(fixtures, 'base.png'), path.join(fixtures, 'recolored.png'), '--out', out, '--fail-on', 'none', '--threshold', '0.5', '--single-file', '--junit'], c)
  assert.equal(code, 0, c.err.join('\n'))
  assert.ok(await exists(path.join(out, 'junit.xml')))
  assert.equal(await exists(path.join(out, 'pairs', 'recolored', 'baseline.png')), false)
  const html = await readFile(path.join(out, 'pairs', 'recolored', 'report.html'), 'utf8')
  assert.match(html, /baseline-src="data:image\/png;base64,/)
  const junit = await readFile(path.join(out, 'junit.xml'), 'utf8')
  assert.match(junit, /<testcase classname="elastishot" name="recolored" time="[\d.]+"\/>/)
})

test('compare --no-config ignores the config of the folder it runs in', async () => {
  const dir = path.join(tmp, 'lenient-project')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'elastishot.config.json'), JSON.stringify({ threshold: 0.1, failOn: 'none' }))
  const args = ['compare', path.join(fixtures, 'base.png'), path.join(fixtures, 'collapsed.png'), '--quiet']
  const lenient = io(dir)
  assert.equal(await main([...args, '--out', path.join(tmp, 'run-config')], lenient), 0, lenient.err.join('\n'))
  const defaults = io(dir)
  assert.equal(await main([...args, '--out', path.join(tmp, 'run-no-config'), '--no-config'], defaults), 1, defaults.err.join('\n'))
})

test('approve reads its argument as a run folder only when it holds a report.json', async () => {
  const dir = path.join(tmp, 'approve-names')
  await mkdir(path.join(dir, 'home'), { recursive: true })
  const a = io(dir)
  assert.equal(await main(['approve', 'home'], a), 2)
  assert.match(a.err[0]!, /no run to approve from/)
})

test('approve without a target or --all explains what it needs; report re-renders a run', async () => {
  const a = io()
  assert.equal(await main(['approve'], a), 2)
  assert.match(a.err[0]!, /approve needs a target or --all/)
  const r = io()
  assert.equal(await main(['report', path.join(tmp, 'run-collapsed')], r), 1)
  assert.match(r.out.at(-2)!, /1 failed/)
  const missing = io()
  assert.equal(await main(['report', path.join(tmp, 'nowhere')], missing), 2)
})

test('a pair line ends with the codes of its warnings, so a partial pass does not read as a clean one', () => {
  const base = {
    id: 'projects--desktop', name: 'projects', target: 'projects', viewport: { name: 'desktop', width: 1280, height: 800 }, failReasons: [], regions: [], artifacts: {},
    baseline: { source: 'b', map: true }, candidate: { source: 'c', map: true },
  }
  const summary = (warnings: Array<{ code: string; message: string }>) => ({ passed: true, similarity: 1, counts: { added: 0, removed: 0, changed: 0, moved: 0 }, warnings, structural: { matchedRows: 1, insertedRows: 0, deletedRows: 0 } })
  const line = (warnings: Array<{ code: string; message: string }>) => pairLine({ ...base, status: 'passed', summary: summary(warnings) } as unknown as Parameters<typeof pairLine>[0])
  assert.equal(line([]), 'PASS projects [desktop]  score 100.0%  +0 -0 ~0 >0')
  assert.equal(line([{ code: 'PARTIAL_COVERAGE', message: 'm' }]), 'PASS projects [desktop]  score 100.0%  +0 -0 ~0 >0  warning: PARTIAL_COVERAGE')
  assert.equal(
    line([{ code: 'PARTIAL_COVERAGE', message: 'top' }, { code: 'ALIGN_LOW_SPREAD', message: 'x' }, { code: 'PARTIAL_COVERAGE', message: 'bottom' }]),
    'PASS projects [desktop]  score 100.0%  +0 -0 ~0 >0  warnings: PARTIAL_COVERAGE, ALIGN_LOW_SPREAD',
  )
})
