# Hourly graph integrity

The existing batchHourly timer runs at the top of the hour. The invocation hook in api/src/index.ts calls runHourly around the normal deadline and league processing. At 02:00 Sydney time, before acquiring the hourly write lock, it calls `system/backup` as the bot to back up the graph to backup/guids.DD using the Sydney day of month. A failed or busy backup is logged and does not block deadline processing.

The bot uses `message/create` to post a warning in the first hourly run with 24 hours or less and more than 23 hours remaining to accept or complete a ladder match. At expiry the defender forfeits and the challenger wins without another chat message or push. Each self-call receives a fresh invocation ID and its own API activity row. Scheduled work retains its timer invocation ID.

## Away players on active ladders

Each complete playing period away costs one position when another competitor can move up. The default period is nine days. Only Win Points ladders award one point per actual drop. Returning players still enter the normal cooling period.

The hourly scan works from the bottom up. An away player cannot move up, so a drop can wait for another away player immediately below to move or return. When everyone below is away or the player is last, completed periods pass without a drop or points. A doubles pair has one clock from the first partner leaving until both are back.

The ranked relation stores the start of the current period in `away_since`. The first run starts the clock for older absences with no recorded start. Look for `ladder/away-drop` in the activity log.

## League rounds

A round becomes due for automatic advancement 504 hours after its `opened_at` timestamp. Players can submit scores while the match and round remain active. The first hourly run at or after that threshold closes the round and opens the next pending round. Manual advancement also starts a fresh 504-hour window.

## Repairs

- Inspect a complete graph under the exclusive maintenance gate. Defer inspection when another writer is active. Respect live entity guards and use conditional writes. Stop starting repair writes after the 30-second inspection budget.
- Repair mirrors where the application has a known forward writer. An inverse membership alone cannot create a membership or grant admin rights. Report ambiguous ownership and conflicting admin flags for review.
- Remove abandoned ladder challenge links only when the match is missing and all its links are older than an hour. Report other dangling references. Release stale busy status only where the ladder and outstanding match links support that decision.
- Finish interrupted join rejections, creation rejections and challenge withdrawals. Keep admin membership when removing a join application. Older withdrawal versions are respected when present.
- Resume competition draws, pending scores, league season draws, round closures, league replacements and team imports using the same entity guards and application services as interactive requests. External imports run outside exclusive graph maintenance. Missing or inconsistent source data can require review.
- Look for graph/integrity and graph/recover activities and Function warnings. The next run retries unfinished work.

## Publication and delivery

The exporter preserves actual states and club boundaries. It still strips obsolete private properties during migration. The app filters transitional entities, related fixtures and both directions of incomplete requests. Recovery does not require a user to click a retry button.

Hourly writes share one publication request. A failed publication leaves the request in ops and defers notification delivery. The queue stores message details and user or device IDs, never subscription secrets. A transient push failure retries the affected device. Expired subscriptions are cleared. Each run handles up to 100 queued messages. Retry records expire after five attempts or 24 hours. Delivery is best effort and a crash after provider acceptance can cause repeat delivery.

## Expected ops contents

Expired OTP helpers are deleted once the code, send window, failure window and any lockout have all expired. Active guard leases, live OTP limits, court bookings and unfinished work can survive a run. Completed court claims are removed only when their confirmed reference matches the booking for the completed match. Unknown booking outcomes require provider reconciliation. Scores, replacements, unprocessed notifications and rejection context needed after relationship deletion are preserved until handled. The graph state alone identifies new draws and withdrawals.

## Court bookings

Play Tennis fields use `ext_provider`, `ext_reference`, `ext_court_id`, `ext_court_name`, `ext_date` and `ext_time`. The app controls `name`, `state`, `summary` and the fixed `duration` in minutes. Existing rows with `reference` remain readable.

Pending Play Tennis selections are private to each participant and keyed by match and user in the court_booking partition. Selecting another slot replaces only that user’s selection. The hourly job removes selections at least an hour old. Confirmation clears every pending selection for that match.

Each confirmed booking has mirrored links to its match, club and booking user (role `booked_by`). Cancelling changes the booking state to `cancelled` and leaves the links in place. Only confirmed bookings appear on the match. The private `ops` claim is keyed by match and retains the original booking ID and caller for retries. No booking operation writes the match row.

Older inline bookings remain readable and are linked on a repeat booking request or cancellation. The original booker is unknown for these records. The deadline and court availability checks respect a legacy saved timestamp only for its original match state.
