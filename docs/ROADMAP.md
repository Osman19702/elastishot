# Elastishot roadmap

Elastishot compares two screenshots of a UI the way a person does: it lines
them up first, works out which sections moved, grew or collapsed, diffs what
is left, and names the DOM element behind every change. This roadmap says
where it goes from here. Dates are targets, not promises; the order is the
commitment.

## Principles that do not change

- **The core stays MIT.** Engine, CLI, reports, viewer, capture and locators
  are open source now and will not be relicensed, gated or thinned out to
  sell them back.
- **No telemetry.** The CLI talks only to the URLs you give it.
- **Local first.** Baselines are files in your repo; reports open from disk.
- **Honest output.** Every warning the engine raises reaches the report. A
  comparison that had to fall back says so.

## 0.1 — Foundation (September 2026, done)

The first release candidate exists and is field-tested.

- Feature alignment (ORB + RANSAC, snapped to a similarity or a whole-pixel
  shift) so zoomed, cropped and shifted captures line up before any pixel is
  compared.
- Structural alignment: horizontal strips matched by sequence alignment, so
  a collapsed FAQ or an inserted banner does not turn everything below it
  into a change.
- Region kinds: added, removed, changed, moved; move detection by template
  matching.
- Element maps from Playwright captures; every region named by the smallest
  element covering it (test id, id, role and name, then a CSS path).
- Reports: summary page, pair page with the embeddable viewer (slider,
  flip, blink, overlay, diff), JSON, JUnit XML.
- CLI: `compare`, `snapshot`, `run`, `approve`, `report`; config file with
  targets × viewports; exit codes for CI.
- Four test tiers: 147 unit, 44 engine, 30 browser, 30 Gherkin acceptance
  scenarios; a field test on 13 real public pages; the Lumen UI lab
  (`examples/ui-lab`) with ground truth that scores every run.

## 0.2 — Trust (September 2026, done)

Make every result easier to believe and harder to misread.

- **Exact row alignment** (shipped ahead of 0.2): same-scale captures are
  aligned row by row from row hashes, so insertions of any height keep the
  rows below them exact. The lab's noise count went from 19 regions to 1.
- **Lanes for side-by-side columns** (0.2.0): a column that grows on its own
  is aligned on its own, so a card whose columns grow unevenly is no longer
  reported as stripes across the whole card.
- **Ignore by selector**, not only by box: `ignore: ['[data-testid=clock]']`
  masks the element wherever it lands. *Shipped in 0.3 as ignore by locator.*
- **GitHub Action** with a job summary and the run folder as an artifact.
  *Shipped in 0.3: `elastishot pr` writes the job summary, and a separate
  Action wraps it.*

The rest of the 0.2 plan did not ship: column-axis alignment, move naming,
the old and new size of resized elements, flaky-region memory and the
performance work. Those items are under
[Still open on trust](#still-open-on-trust).

## 0.3 — Pull requests (October 2026, done)

Make the first useful check one command, with nothing to set up first.

- **`elastishot pr`:** the base commit and the working tree, both served here
  and captured in one run, compared with no committed baselines. It writes a
  Markdown summary for the GitHub job summary.
- **The CLI traps found in field use are fixed:**
  - `run` honours capture flags;
  - single-file runs can be approved;
  - an ad-hoc `compare` no longer breaks `approve`;
  - `run --update --force` refreshes drifted baselines.
- **Capture setup for apps that keep state in the browser:** locale, time
  zone, a pinned clock, a setup hook, storage state objects, finishing
  animations, an `expect` selector, and redirect warnings.
- **Ignore by locator**, resolved through the element maps on both sides.

## 0.4 — No silent passes (December 2026, done)

A pass must mean the page was compared. A review of real runs found five ways
a change could pass, or be reported as something it was not, and 0.4.0
closes them.

- **Content added at the foot of a page is reported.** On a dark page the
  padding below a new last card counted as blank. The card was left at the
  edge as a crop, and the pair passed at 100% with only a `PARTIAL_COVERAGE`
  warning.
- **Warnings reach every report.** The console line, `summary.md` and the
  summary page show them. A pass that left part of the page out stays in
  front of the reviewer.
- **`pr` compares the right pages.** An absolute `serve.dir` serves each side
  from its own tree, and a saved `storageState` signs both sides in. A base
  page that fails to capture is an error, not a new page.

## 0.5 — Teams (first half of 2027)

Make the workflow shared rather than personal.

- **Approve from the report.** A button on a failed pair writes an approval
  file the CLI applies with `approve --from-report`; reviewers never touch
  the baselines folder.
- **History.** A run knows its predecessor; the summary shows what changed
  since the last run, not since the baseline.
- **Component mode.** Capture every story of a Storybook (or any list of
  URLs with a selector) as its own target.
- **Firefox and WebKit** captures through Playwright, with per-browser
  baselines.
- **Reporters as plugins:** PR comment reporter, Slack reporter, S3 upload,
  each a small package using the public `Reporter` contract.

## 1.0 — Stable (second half of 2027)

Freeze what people build on.

- `elastishot.report/1` and `elastishot.element-map/1` schemas declared
  stable; the plugin, reporter and `comparePair` APIs frozen with a
  deprecation policy.
- A published benchmark: the UI lab and the field-test set run against
  pixelmatch and BackstopJS with false positives and misses counted.
- Documentation site with the live demo, the lab report and the field test.
- Report accessibility: keyboard paths through the viewer, screen-reader
  labels for regions, reduced-motion blink.

## Beyond 1.0 — Hosted (after 1.0)

The open core stays complete; a hosted service adds what a team cannot keep
in a repo: baselines per branch with retention, history across runs,
shareable report links with access control, checks and comments through a
GitHub App, approval in the browser. It consumes the same public report
format and is an opt-in reporter; the CLI never contacts it unless
configured.

## Still open on trust

These are the items from the 0.2 plan that did not ship, and what 0.4.0 left
open. Each would make a result easier to believe, but none has a release yet.

- **Same-capture mode.** `run` and `pr` capture both sides with the same
  viewport. In those runs, a band at the edge is content that was added or
  removed, never a crop. Today a bar under about 30 rows, or a banner taller
  than about a tenth of the capture, still passes with only a
  `PARTIAL_COVERAGE` warning when it is added at the very top.
- **Removals at the foot of a dark page** are reported as removed, not as
  small changed regions.
- **Column-axis structural alignment.** Sidebars that widen and columns that
  reorder are the biggest remaining source of noise. The strip alignment gains
  a horizontal pass.
- **Move naming.** Moved blocks name both the element that left and the
  element that arrived, and swapped cards read as "moved", not "changed".
- **Resized elements** appear in the changed-elements table with their old and
  new size, not only the change.
- **Flaky-region memory.** Regions that flip between consecutive runs of the
  same target are flagged as unstable instead of failing the run again.
- **Performance:** worker threads for multi-target runs, and an optional WASM
  SIMD build of opencv.js.

## Native screenshots

Image pairs from emulators, simulators, Maestro, Detox and Appium already
compare today; [MOBILE.md](MOBILE.md) has the recipe. These items would bring
native screenshots into the baseline workflow. They are ranked by value for
effort.

1. **File and command targets.** A target can be a PNG (`image`) or a command
   that writes one, next to `url`. `snapshot --from <png>` creates a baseline
   folder, and `compare --pairs <json>` puts N pairs in one run folder.
2. **Device presets.** `devices[]` with status-bar and home-indicator masks and
   per-device diff tolerances, plus a `DEVICE_SIZE_MISMATCH` warning.
3. **Native element maps.** Converters from Maestro hierarchies, `uiautomator`
   dumps, Appium page source, Detox view hierarchies and `idb` to
   `elastishot.element-map/1`; an `elastishot map` command; and per-side maps
   on `compare`.
4. **Ignore by locator for native maps,** with `id=` and `text=` selectors.
5. **Capture conditions in `meta.json`:** device, OS, locale, appearance and
   font scale, and a `BASELINE_CONDITIONS_DIFFER` warning.
6. **Drift between platforms:** compare the changed-locator sets of two runs,
   for example web against native or iOS against Android.
7. **Stitching** of scroll series, and a `group` per pair for galleries.
8. **A capture adapter contract** that does not import Playwright, so a
   Maestro-backed adapter can be configured.
9. **Report details:** device and appearance on the pair page, and the device
   in JUnit names.

## Smaller items from field use

These came out of capturing a React-Native-for-Web app, but each one helps
ordinary web pages too.

- `capture.waitForQuiet`: wait until the DOM stops changing for N ms, for
  animations driven by `requestAnimationFrame` and lists that render in
  batches.
- **"Added" for content in empty space.** A block that appears where the
  baseline had only background is reported as `changed`; it could be reported
  as `added`.
- **Device emulation:** `viewports[].device` mapped to Playwright's device
  descriptors (mobile, touch, user agent, pixel ratio), and a warning when
  content overflows the viewport sideways.
- **A font and platform guard:** record the platform and the resolved body
  font, and warn when a baseline and a candidate come from different platforms.
- **Colour-scheme and locale expansion** like viewports, so each target does not
  have to be repeated per theme.
- **Dialog policy** (`accept`, `dismiss` or `fail`) and stubs for browser APIs
  that interrupt a capture.
- **Scenario steps in config:** JSON steps (`click`, `scrollTo`) that reach a
  state without a JS `waitFor` function.
- **Inner scroll containers:** capture the full height of an element that
  scrolls inside a fixed body.

## How to influence this

Open an issue with a pair of screenshots that Elastishot gets wrong. Real
pairs move items up this list faster than anything else.
