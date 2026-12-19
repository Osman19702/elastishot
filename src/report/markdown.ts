/**
 * A Markdown summary of a run, for a GitHub job summary or a pull request
 * comment: one table row per pair that needs a look, the passed pairs folded
 * away below.
 */
import type { WarningCode } from '../core/types.ts'
import type { PairReport, ReportJson } from './schema.ts'

export interface MarkdownOptions {
  /** The heading when the run has no pull request context. */
  title?: string
  /** A link to the full report: an artifact or a hosted page. */
  reportUrl?: string
  /** Upper bound in bytes; GitHub takes at most 1 MiB per step summary. */
  maxBytes?: number
}

const SIGN = { added: '+', removed: '-', changed: '~', moved: '>' } as const

/** The changed elements with pixel evidence, the most evidence first: what a summary line names. */
export function topLocators(p: PairReport, n = 3): string[] {
  return p.locators?.changedLocators.filter((l) => l.evidence.includes('pixels')).slice(0, n).map((l) => l.locator) ?? []
}

/** The codes of the warnings the comparison raised, each once, in the order raised. */
export function warningCodes(p: PairReport): WarningCode[] {
  return [...new Set((p.summary?.warnings ?? []).map((w) => w.code))]
}

/**
 * Warnings after which a pass does not speak for the whole page: part of it
 * was not compared, or the capture was not the page that was asked for. A
 * pair with one of them needs a look even when it passed.
 */
export const UNTRUSTED_PASS: ReadonlySet<WarningCode> = new Set<WarningCode>(['PARTIAL_COVERAGE', 'CAPTURE_ERROR_PAGE', 'CAPTURE_REDIRECTED'])

/** Whether a pair belongs in front of a reviewer: it did not pass, or its pass leaves something out. */
export function needsALook(p: PairReport): boolean {
  return p.status !== 'passed' || warningCodes(p).some((c) => UNTRUSTED_PASS.has(c))
}

/** Text safe inside a table cell: no pipe ends the cell, no newline ends the row. */
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
/** An inline code span that survives backticks in the text. */
const code = (s: string): string => (s.includes('`') ? `\`\` ${s} \`\`` : `\`${s}\``)

function row(p: PairReport): string {
  const s = p.summary
  const similarity = s ? `${(s.similarity * 100).toFixed(1)}%` : ''
  // In backticks: a pair of ~ would otherwise turn the cell into strikethrough.
  const counts = s ? code((Object.keys(SIGN) as Array<keyof typeof SIGN>).map((k) => `${SIGN[k]}${s.counts[k]}`).join(' ')) : ''
  const elements = p.error ?? (p.status === 'new' ? p.failReasons.join('; ') : topLocators(p).map(code).join(', '))
  const warnings = warningCodes(p).map(code).join(', ')
  return `| ${cell(pairTitle(p))} | ${cell(viewportName(p))} | ${p.status === 'failed' ? '**failed**' : p.status} | ${similarity} | ${counts} | ${cell(elements)} | ${warnings} |`
}

const pairTitle = (p: PairReport): string => p.target ?? p.name
const viewportName = (p: PairReport): string => p.viewport?.name ?? (p.viewport ? `${p.viewport.width}x${p.viewport.height}` : '')

/** One list item per warning of the pair, with its message: what a reviewer reads before trusting the row. */
function warningItems(p: PairReport): string[] {
  const where = viewportName(p) ? `${pairTitle(p)} [${viewportName(p)}]` : pairTitle(p)
  return (p.summary?.warnings ?? []).map((w) => `- ${cell(where)}: ${code(w.code)} ${cell(w.message)}`)
}

const HEAD = ['| Target | Viewport | Result | Similarity | Regions | Elements | Warnings |', '|---|---|---|---|---|---|---|']
const ORDER = { error: 0, failed: 1, new: 2, passed: 3 } as const

export function renderMarkdownSummary(report: ReportJson, options: MarkdownOptions = {}): string {
  const maxBytes = options.maxBytes ?? 900_000
  const base = report.context?.kind === 'pr' ? report.context.base : null
  const heading = base ? `### Visual check against ${code(base.ref)} (${base.sha.slice(0, 7)})` : `### ${options.title ?? 'Elastishot'}`
  const t = report.totals
  const totals = `${t.passed} passed, ${t.failed} with differences, ${t.new} new, ${t.errors} errors.${options.reportUrl ? ` [Full report](${options.reportUrl}).` : ''}`
  const pairs = [...report.pairs].sort((a, b) => ORDER[a.status] - ORDER[b.status])
  const attention = pairs.filter(needsALook)
  const passed = pairs.filter((p) => !needsALook(p))
  const lines = [heading, '', totals, '']
  let size = lines.join('\n').length
  let dropped = 0
  const fits = (line: string): boolean => {
    if (size + line.length + 200 > maxBytes) return false
    size += line.length + 1
    return true
  }
  const take = (rows: PairReport[]): string[] => {
    const out: string[] = []
    for (const p of rows) {
      const line = row(p)
      if (!fits(line)) {
        dropped++
        continue
      }
      out.push(line)
    }
    return out
  }
  if (attention.length) lines.push(...HEAD, ...take(attention), '')
  // The messages behind the warnings of the pairs above, so that a pass
  // which left part of the page out says which part, here and not only in
  // the full report.
  const items = attention.flatMap(warningItems).filter(fits)
  if (items.length) lines.push('**Warnings**', '', ...items, '')
  if (passed.length) {
    const rows = take(passed)
    if (rows.length) lines.push(`<details><summary>${passed.length} passed</summary>`, '', ...HEAD, ...rows, '', '</details>', '')
  }
  if (dropped) lines.push(`${dropped} more pair${dropped === 1 ? '' : 's'} left out to keep this summary small; the full report has them.`, '')
  return lines.join('\n')
}
