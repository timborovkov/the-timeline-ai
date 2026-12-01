# Product screenshots

Marketing pages reference exact filenames; `screenshot-inventory.test.ts` checks that the referenced assets exist. Keep captions and filenames aligned with the current UI.

Capture from the verified fictional [demo corpus](../../../../../docs/demo-corpus.md), never customer data. Keep the fictional-example label on public examples. Recapture affected views when UI/citation behavior changes rather than treating an old image as evidence of current behavior.

## Recapture

Capture matching `<stem>-light.png` and `<stem>-dark.png` files from the same
fictional seed and framing. Inventory tests require both variants for each public
slot. [Public design](../../../../../docs/design/public.md) owns theme selection,
loading frames and presentation.

Export the root `.env`, run `bun run db:migrate` and `bun run demo:seed`, start
the web app, then run `bun run capture:marketing-screenshots`.
Optional `CAPTURE_STEMS=11-timeline,55-sources-mobile` limits the run to named
stems. `CAPTURE_INVENTORY_ONLY=1` skips extra artifact stems (sign-in, onboarding,
settings, billing, collection indexes) that are not committed here.
`CAPTURE_SKIP_EXISTING=1` resumes a partial run and rechecks dark
files against the luminance ceiling before skipping them. Desktop shots
are 1440×900 at device scale 2 (2880×1800 PNG); mobile shots are 390×844 at device
scale 2 (780×1688 PNG). Both themes are captured in one run. Product-tour phone
slots currently use `53-timeline-mobile`, `54-ask-recap-mobile`,
`55-sources-mobile`, `56-project-northstar-mobile`, and `57-approvals-mobile`. The
script forces `tl-theme`, dismisses only the public analytics consent
dialog/banner (`Reject analytics` / banner `Reject` scoped to
`[data-analytics-choice-banner]` — never bare Approvals `Reject`), asserts the
`html.dark` class on dark captures, and rejects dark PNGs whose mean luminance is
too high. Timeline readiness uses a loaded moment, so a persisted seed clock does
not need to fall on today’s date. Copy the inventory PNGs from
`/tmp/marketing-screenshots` into this directory. The script also copies dark
mobile images to the existing unthemed filenames.
