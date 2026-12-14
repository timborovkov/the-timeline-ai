# Timeline moments

Timeline, Home and digests read moments from `timeline_moments`, a projection
derived from `raw_events`. Source events are never changed by these commands.

## After the migration and after grouping changes

A trigger queues every new or changed raw event, and the worker's
`timeline-moments` queue drains it. Events captured before the migration are
**not** queued, so an existing workspace shows an empty Moments view, Home
activity and pinned moments until it is backfilled. All events mode is
unaffected. Disabled, suspended and deleting workspaces are skipped.

    bun run --filter @timeline/worker backfill-timeline-moments -- --team <teamId>
    bun run --filter @timeline/worker backfill-timeline-moments -- --all

The command is idempotent: it queues the team's events oldest first and drains
them in time order, so chat sessions come out the same on every run. Without
`--reset`, existing moments keep their ids, legacy aliases and generated
headlines. Add `--reset` only when the grouping rules changed in a way that
existing moments cannot follow. A reset regenerates headlines; each rebuilt
moment inherits the ids of the dropped moments whose events it took, so pins
and links saved before the reset keep resolving. Events deleted before the
reset carry no ids forward. Moment headers are hidden and pin cleanup pauses
for the team until the reset finishes. If a reset is interrupted, rerun it: the saved ids are kept between
runs, and cleanup resumes when the rerun completes.

Generated headlines are queued as moments change and run through the shared
inference layer, so a large backfill produces model spend for conversation,
thread and pull-request moments. CI and commit rollups keep deterministic
titles.

## Rolling back the application only

The older worker's pin janitor does not recognise the moment ids this version
saves, and deletes those pins as if their moments were gone. The `raw_events`
triggers keep queueing refresh rows after an application rollback, and an older
worker does not drain them, so the queue grows with every capture.

1. Stop this version's web app and worker, and let the worker finish its
   active jobs. Only this web app creates moment pins, and a headline job
   that has already read its evidence would still send it to the model.
2. Hold a copy of the moment pins:

       CREATE TABLE timeline_moment_pin_hold AS
         SELECT * FROM user_pins WHERE target_kind = 'timeline_moment';

3. Leave the tables in place and drop only the triggers. Edits made from then
   on are never queued, so stored titles and previews can fall behind their
   events. The same transaction marks every workspace as mid-reset, so this
   version starts no headline job until the roll-forward reset has rebuilt
   them, including jobs still waiting in Redis. Run it as one transaction so
   no edit lands between the two:

       BEGIN;
       DROP TRIGGER IF EXISTS raw_events_queue_timeline_moment_insert ON raw_events;
       DROP TRIGGER IF EXISTS raw_events_queue_timeline_moment_update ON raw_events;
       DROP TRIGGER IF EXISTS raw_events_queue_timeline_moment_delete ON raw_events;
       TRUNCATE timeline_moment_refresh_queue;
       INSERT INTO timeline_moment_refresh_queue (team_id, generation)
         SELECT DISTINCT team_id, -1 FROM timeline_moments;
       COMMIT;

4. Deploy the older version.

When rolling forward again:

1. Recreate the triggers from the migration.
2. Run the backfill with `--all --reset`. Edits and deletions made while the
   triggers were gone were never queued, so stored headers and generated
   headlines may describe withdrawn evidence; a plain backfill does not clear
   them, and a reset rebuilds every moment. It finds every workspace marked
   above and clears the mark when that workspace is rebuilt.
3. Put back the held pins. Pins removed on purpose during the rollback come
   back too. Pins for deleted users, or for workspaces that are now disabled
   or deleted, would fail the whole insert, so restore only the rest:

       INSERT INTO user_pins SELECT h.* FROM timeline_moment_pin_hold h
         JOIN users u ON u.id = h.user_id
         JOIN teams t ON t.id = h.team_id
         WHERE t.disabled_at IS NULL AND t.deletion_started_at IS NULL
           AND t.deleted_at IS NULL
         ON CONFLICT DO NOTHING;

4. The copy sits outside workspace purge and user deletion, so remove what
   those would have removed, then list what is left unrestored:

       DELETE FROM timeline_moment_pin_hold h
         WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = h.user_id)
           OR NOT EXISTS (SELECT 1 FROM teams t WHERE t.id = h.team_id
             AND t.deletion_started_at IS NULL AND t.deleted_at IS NULL);
       SELECT h.team_id, count(*) FROM timeline_moment_pin_hold h
         WHERE NOT EXISTS (SELECT 1 FROM user_pins p
           WHERE p.team_id = h.team_id AND p.user_id = h.user_id
             AND p.target_kind = h.target_kind AND p.target_key = h.target_key)
         GROUP BY h.team_id;

   What remains belongs to disabled workspaces. Those pins are lost when the
   copy is dropped; drop it in the same change window all the same, since
   nothing else would ever clean it up:

       DROP TABLE timeline_moment_pin_hold;
