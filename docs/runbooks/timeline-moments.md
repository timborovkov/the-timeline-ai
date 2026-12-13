# Timeline moments

Timeline, Home and digests read moments from `timeline_moments`, a projection
derived from `raw_events`. Source events are never changed by these commands.

## After the migration and after grouping changes

A trigger queues every new or changed raw event, and the worker's
`timeline-moments` queue drains it. Events captured before the migration are
**not** queued, so an existing workspace shows an empty Moments view until it is
backfilled. All events mode is unaffected.

    bun run --filter @timeline/worker backfill-timeline-moments -- --team <teamId>
    bun run --filter @timeline/worker backfill-timeline-moments -- --all

The command is idempotent: it queues the team's events oldest first and drains
them in time order, so chat sessions come out the same on every run. Without
`--reset`, existing moments keep their ids, legacy aliases and generated
headlines. Add `--reset` only when the grouping rules changed in a way that
existing moments cannot follow. A reset regenerates headlines and recomputes
legacy aliases from the events, so pins to current and pre-materialization ids
still resolve, but aliases a moment had collected from earlier regrouping are
dropped and pins that relied on them can stop resolving.

Generated headlines are queued as moments change and run through the shared
inference layer, so a large backfill produces model spend for conversation,
thread and pull-request moments. CI and commit rollups keep deterministic
titles.
