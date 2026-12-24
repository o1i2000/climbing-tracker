# Climbing log

A phone-first training log: what to do next, strength trends, climb list progress and the plan.
It is a static site (no build step, no dependencies). Everything it shows comes from `data.json`.

## Updating
Two ways, both write the same `data.json` (the single source of truth):

1. From the site. Log a session, add a Tindeq test (CSV import or by hand), mark climbs sent or add climbs.
   Plan, Saving: paste a fine-grained GitHub token (this repo only, Contents read and write). It is kept in the
   browser's localStorage and never committed. Each change becomes a commit to `data.json`; if the phone is offline,
   changes wait in a queue and upload later. Changes are idempotent ops, so a retry never double-adds.
2. Send Claude board screenshots or a CSV; Claude edits `data.json` and pushes. Keep `rev` going up by one per commit.

GitHub Pages redeploys in about a minute.

- `rev`: integer, +1 per commit. The site prefers its own just-saved copy until the deployed file catches up.
- `sessions`: one row per session, each with an `id`. `type` is Finger, Board, Pull, Weakness or Stretching. `readiness` is 1 to 5 or null.
- `lists[].climbs[]`: set `sent` to true, add `tries` (and optionally `dateSent`).
- `strength`: add a row per Tindeq test (with an `id`) (`type` is "20mm half crimp" or "Pinch block", kg values, optional `time` as "HH:MM").
- `updated`: today's date.

## Do-next logic (app.js, `recommend`)
- Finger and Board need 2 days between them.
- A session is done for the week if it was logged in the last 7 days at its weekly target.
- Day after Finger or Board: Weakness (light day). Otherwise the most overdue open session.
- Readiness 1 or 2 (tapped on the Today screen) makes it a light day.
- If a training session is already logged today, the suggestion is for tomorrow.

## Testing
`python3 -m http.server`, then open `/?today=2026-11-17` to pretend it is another day.

## Days and groups
`groups` in `data.json` lists which tasks share a day, for example `[["Finger","Pull"],["Board"],["Weakness"]]`.
They stay separate tasks: logging one never ticks the other. The Today suggestion treats a group as one day, and a
group waits if its heavy member (Finger) is inside the 2-day gap after Board.

## Workouts
`workouts.<Session>.exercises[]` drive the screens opened from the Plan tab. An exercise has `sets`, `reps`, `unit`,
`load`, `how` and `timers`. An exercise with `variants` is a "pick one" (Pull's main lift); the session title is
prefilled with the variant name so the next visit can show what was done last.

## Climb days and single exercises
- `Climb` is a session type for a normal climbing session (a tired day instead of Board). It counts as a training day
  in the load figures and the calendar, is not heavy, and ticks off no weekly target.
- `parts[]` holds exercises ticked off on their own: `{id, date, session, exercise, name, detail?}`. Ops: `addPart`,
  `deletePart`. Parts from the last 7 days count towards that session's week (`partsFor`). Ticking every exercise in a
  workout makes `statusFor` return done, and the last required tick also logs the workout as a session for that day
  (`autoSessionOp`): `{date: today, type, title, readiness, details: "", auto: true}`, sent in the same commit as the tick.
  The title is the option used (for example the Finger variant), readiness is the Today rating if set, and nothing is added
  when the week already has a session of that type. Optional exercises never trigger it. Undoing a required tick removes the
  latest `auto` session of that type from the last 7 days. Logging a session by hand still works as before.

## Weight and time tracking
An exercise with `track: true` (currently the one-arm hangs) shows editable Weight (kg) and Time (seconds) fields, a
Start timer button that counts down the entered time, and Save this set. Saved sets live in `setLog[]`
(`{id, date, session, exercise, name, load, seconds}`, ops `addSetLog` / `deleteSetLog`) and appear newest first under
Previous sets. The fields start from the last saved set, and unsaved typing is kept in `track:<exercise id>` in the
browser so a re-render does not wipe it. Set `track: true` on any other exercise in `data.json` to switch it on there.
Today's sets are numbered in the order you did them (Set 1, Set 2) and saving a set ticks the next dot.

Previous sets and the progress chart sit in two dropdowns under the buttons, shut to begin with so a long history does not
fill the screen. The Previous sets row says how many there are and the date of the last (or how many you did today). Each
dropdown remembers whether it is open (`hist:<exercise id>`, `chart:<exercise id>`), so saving or removing a set does not
close it.

The progress chart (any tracked exercise that logs a weight, except ones whose weight is help from the pulley) plots the
mean weight of the sets, with a By week / By day switch (remembered in `chartmode:<exercise id>`; exercises done one hand
at a time start by week, the rest by day). A week runs Monday to Sunday. Exercises with `hands` get a line per hand, right
in the same blue and left in the same orange as the 20mm chart, with a legend, a trend line under the chart for each hand
(first point to last, with the change in kg) and a tooltip listing both hands for the tapped point. Sets saved before hands
were recorded draw as a grey dashed line, or as a plain line if no set has a hand yet. A Show table button swaps the chart
for the same numbers as a table.

With `hands: ["Left", "Right"]` on a tracked exercise (the one-arm hangs; Sloper rollers used it until they left the plan) the panel has a Left / Right
switch and each hand keeps its own weight: switching hands loads that hand's last saved weight (its typed-but-unsaved
weight if there is one), and saving a set stores the `hand` with it. After a set the switch moves to the other hand, so
left and right alternate. Old sets without a hand are only used as the starting weight when a hand has none of its own.
Because each saved set is one hang by one hand, `sets` is the total for both hands. An exercise with `hands` and reps written
as "3 per hand" is shown as "6 hangs, 3 per hand" (the word comes from its `unit`), and the dots count "of 6 hangs".

`track: "reps"` logs weight and reps for each set instead of time (no timer), so every set can use a different weight.
It is on for Weighted pullups, which is a variant of Main pull, and works on any variant. Entries gain `reps`
(`{..., load, reps, seconds: null}`). With nothing saved yet the fields start from the planned weight and reps; after
that they start from your last set, so a pyramid such as 30, 35, 40 kg is one edit per set. Reps must be a whole number
from 1 to 100 and weight 0 to 200 kg (0 is bodyweight).

A `track: "reps"` exercise (weighted pull-ups) has the same Progress chart dropdown. It starts by day and plots one point
per day: the mean weight of that day's sets (sets with no weight are skipped), on a date axis. Tap a point, or use the left
and right arrow keys, to see that day's sets in a tooltip.

`chart: "lifts"` (with `track: "reps"`) is for exercises where every lift counts the same, such as Pinch block lifts (5 sets
of 5 lifts, 25 lifts in a session). Each saved set is a weight and the number of lifts you did in it, so a longer set or an
extra set is just another save. The "Lifts today: N of 25" line adds up the lifts saved today; the 25 is the sets times the
lifts per set, so it follows the cycle. Saving needs both the weight and the lifts. The Progress chart plots the average
weight per lift, not per set: 2 lifts at 30 kg and 8 at 40 kg is 38 kg, where the plain mean of the two sets would be 35.
The tooltip and table show "N of 25 lifts" for a day and the lift count for a week, and sets saved without lifts are left out.

## Stretching routine
`workouts.Stretching` is two sessions that you alternate, with no fixed days. Each exercise has `session: 1` or `2`, or no
session (null or missing) to show in both. `workouts.Stretching.sessions` holds each session's `name` and `note`, and
`progress` is a list of lines shown as a progression note. Session 1 is side splits (wide leg side squats, weighted pancake,
wide leg raises over the bottle, a side split hold, an optional Copenhagen plank) and Session 2 is hip flexors and
hamstrings (low lunge, weighted straight leg floor touch, seated pike leg lifts, horse stance hold). The wall foam roller
forearm roll has no session, so it is in both, and wrist stretching is optional in both. Pigeon pose is kept in Removed.

The Stretching page has Session 1 and Session 2 buttons. It opens on the one you did not do last time (`nextStretch`),
unless you tapped one (kept for that day in the browser as `stretch-sel:<date>`) or one is already logged today. A logged
Stretching session is titled `Session 1` or `Session 2` (the app fills this in, both for the automatic session and for
Log a session on this page and on Today); `sessionNo` reads the number back from the title. Older sessions without a
number are ignored when picking the next one. Nothing stops you picking the session you did last, but the page says so.
Edit and Add a stretch have a Session choice (Session 1, Session 2 or Both).

Stretching has no weekly tick buttons (its target is sessions per week, not parts). The Edit sheet changes sets, reps,
weight, the description and the session of any exercise. An exercise with a `hold` key (seconds or null) also gets a Hold
field and a timer button once it is set. The weighted pancake uses `track: true`, so it has editable weight and time with a
history of previous sets. In the deload week of the cycle the sets of every stretch are cut to about half, like the other
workouts (`withCycle`).

## Stopwatch
The Strength tab opens with a stopwatch (`stopwatchCard` in `app.js`) that counts up in tenths of a second, with Start, Pause,
Resume, Lap and Reset. Reset is off while it runs, and Lap only works while it runs; the last five laps are listed, newest
first, each with its split and the total. Its state is kept in the browser under `stopwatch` (`running`, `startedAt`,
`base`, `laps`), not in the page, so it keeps counting when you change tab or the page redraws, and after a reload it is
still right because it works from the stored start time. It asks the phone to keep the screen on while it runs. Nothing is
saved to `data.json`. The separate countdown timers on exercises are unchanged.

## Coming up (Today tab)
Greyed-out rows in This week say when they are free again (`nextFree`: the first day `statusFor` returns go, if nothing
else is logged). Under it, Coming up (`outlook`) runs `recommend` forward day by day, adding each suggestion to a copy of
the sessions so the next day sees it. The first row is always the next day, even if it is a rest day; after that only days
with a session are listed, up to four rows over 10 days. Each row also gives the rough-day alternative (`recommend` with a
readiness of 1) and, for Finger, that week's repeater dose from the cycle. It is only a projection: logging something
different changes it straight away.

## Ticking a stretch today
On a Stretching exercise, `Mark done` (or the set dots when `sets` is set) ticks it for today. These ticks live in the
browser under `done:<date>:<id>` and `fin:<date>:<id>`, so they reset on their own each day. The header shows
`Today: n of <stretches in the session on screen> done` and `This week: n of <targets.Stretching> sessions logged`. When the last required stretch of the session on screen is ticked (optional ones never wait), a Stretching session
(`auto: true`, titled `Session 1` or `Session 2`) is logged for today; undoing a stretch removes it again, and ticking in
the other session never undoes it. The app also refreshes its idea of
today when it is reopened after midnight.

## Same-day shoulder warning
`data.clashes` lists groups of exercises that should not share a day. The shoulder group is the Pull day isometric cable holds
and band raise holds plus the Weakness day face pulls and Y's to I's. Each group has a `title`, a short `what`, the `exercises` (ids) and
the `advice` shown in the sheet. Only exercises from different sessions clash, so the cable holds and band raise holds together on a
Pull day never warn. The check (`Log.clashFor` in `log.js`) looks at everything done on the same date: parts ticked, sessions
logged, and sets or Mark done ticked on this phone (`done:<date>:<id>`, `fin:<date>:<id>`).

The warning appears on the first set you tick of an exercise (so it comes before you do the rest of its sets), when you
use `Tick off for this week`, and when you save a session that would put both days together. It names the exercises and
the total sets. `Leave it for another day` (or `Go back`) changes nothing; `Do it anyway` goes ahead and remembers the
choice for that date (`clash-ok:<date>:<clash id>`), so you are not asked again for that clash on the same day.
Nothing is blocked. Mark done is not checked (no stretching clash exists). Add another entry to `clashes` to guard other pairs.

## Narrow screens
Layout grids use `minmax(0, 1fr)` so a column can shrink instead of widening the page. The Today title is sized from the
screen width (`min(52px, (100vw - 96px) / 5.7)`), so a long day name such as Weakness or Stretching cannot push the page
past the edge. The sheets clip sideways overflow, and the date field drops the iPhone Safari native width so it follows
the sheet. Check by opening Log a session at 320, 375 and 390 px wide with a wide font and confirming the page and the
sheet have the same scroll width as the screen.

## Training cycle (Cycle tab)
`data.cycle` turns the plan into a fixed block: `start` is a Monday, and each entry in `weeks` is seven days. Cycle 1 runs weeks 1 to 4 (Build), 5 (Deload), 6 and 7 (Intensify) and 8 (Benchmarks). When the cycle ends, add a new `cycle` object (or edit `start` and `weeks`) and the whole app follows.

- A week has `phase`, `title`, `aim`, `sessions` (Board, Pull and Weakness text), `fingerNote`, and optionally `scale` and `rx`.
- Finger targets come from `rx['f-rep']` (Tindeq repeaters at home) and `rx['f-oah']` (one-arm hangs on the gym pulley). `rx.pct` is a percentage of the highest of the last three 20mm Tindeq tests, so one bad day cannot lower the targets, and a new max pull changes next week's numbers. For the one-arm hang the help from the pulley is worked out from `athlete.bodyweight`.
- Notes in `rx` can use `{pct}`, `{left}`, `{right}`, `{leftHelp}`, `{rightHelp}`, `{peakLeft}` and `{peakRight}`; they are filled in from those peaks.
- `rx` maps an exercise id to this week's `sets`, `reps`, `load`, `hold` and a `note`. In Pull and Weakness the workout shows those instead of the usual numbers, with the note under the dose. Edit this exercise still changes the usual numbers (`workouts`), not the cycle's.
- `scale` (the deload uses 0.5) halves the sets of every Finger, Pull and Weakness exercise that has no `rx.sets` of its own.
- `goals[]` each have a `metric`: `peak` (best 20mm test since the start vs `target.right`/`target.left`), `pullup` (heaviest `p-pullups` set at `target.reps` or more), `pinch` (best Pinch block test; the first test in the cycle is the baseline, the target is `targetPct` above it, and with no test yet it shows that it is waiting for the block), `list` (sent count in `list`) and `bench` (a send logged for the benchmark). Progress is read from what is logged, so nothing is entered twice.
- `benchmarks[]` are results typed in by hand. `unit` is `s` (a hold in seconds), `kg` (added weight, negative for help; `pctBodyweight: true` also shows it as a percentage of bodyweight), `reps` (a count, `noun` names it), `cm`, or anything else for the name of a climb. `better` is `up` or `down` and decides whether a change reads as better. Each result is a row in `benchLog` (`id`, `date`, `bench`, `value`, `note`, and `bw` for `pctBodyweight` tests so the percentage does not move when your weight does), added with the `addBench` op and removed with `deleteBench`. The sloper hang benchmark and goal were removed when sloper work left the plan; goals of `metric: "benchGain"` no longer exist.

### Repeat a week
`cycle.repeats` is a list of Mondays, each one a calendar week that runs the previous plan week again. `cycleSlots(c)` turns it into the real calendar: every Monday-to-Sunday week, and which plan week it runs. Every week after a repeat moves back seven days, including the deload and the benchmark week, and `cycleInfo` and `weekSpan` follow, so the strip, hero, home card, workout line, finger targets and the benchmark dates all shift together. The data from `cycle.start` still counts for the goals, whatever the repeats. The Repeat a week section on the Cycle tab has two buttons: **Repeat last week** makes the current calendar week a repeat of the previous plan week (use it on Monday when last week mostly did not happen), and **Do this week again next week** flags next Monday. Repeats can be stacked. Coming and current repeats have an Undo button; finished ones do not, so the current week cannot shift by accident. Ops: `addRepeat` and `deleteRepeat` (`{week: "2026-12-14"}`), both safe to apply twice.

### Baseline tests
`benchmarks[]` with `group: "baseline"` are five tests: four from the Lattice assessment, the two-arm 7 s hang on the 20mm (added weight, shown as % of bodyweight), 60% repeaters (full 7 s hangs; the load is worked out from the latest hang result), forward bend and pancake (cm, lower is better), and the side split (heel to heel distance in cm, wider is better, from Lattice's side split page). They show in a Baseline tests section on the Cycle tab, one dropdown each with the protocol, first result to latest and the change, plus the retest date (the benchmark week, which moves if you repeat a week). The video had no transcript, so the protocols are written from Lattice's own pages; the two flexibility measures are chosen to need only a step, a ruler and a phone.

## Remove and add exercises
Every workout page has an **Add a stretch / Add an exercise** button at the bottom, and the Edit sheet of any exercise (except a "pick one" such as Finger work) has **Remove this exercise**. Removing only marks it (`removed: true` on the exercise, op `setExercise` with `fields: {removed: true}`), so nothing logged against it is lost. Removed exercises sit in a **Removed** dropdown under the list with a Put back button, which sets `removed: false`. Everything that counts or lists exercises goes through `liveEx(w)` in `app.js`, so a removed exercise is not shown, not counted in "n of total", not required for the session and not ticked by automatic logging. Because "everything done" changes, removing the last unfinished exercise logs the automatic session (weekly workouts, or today for Stretching), and putting back one that is not done takes an automatic session away; a session you logged by hand is never touched. A workout with no exercises left never logs an automatic session.

New exercises are added with the `addExercise` op (`{workout, exercise: {id: "x-…", name, sets, reps, unit: "set", load, how, timers: [], hold?, optional?}}`, applied once per id) and go at the end of the list. Name is required and must be new in that workout, sets are 1 to 30, hold time (1 to 600 s) adds a timer button, and weekly-tick workouts also offer Optional (`optional: true`: can be ticked, the session never waits for it). They can be edited and removed like any other.

## Finger workout
`workouts.Finger` mirrors how the finger session is actually done: "Finger work: pick one" is either Tindeq repeaters at home (`f-rep`: 4 sets of 5 reps, 3 s on, 4 s off, one hand at a time with 20 s between hands, 200 s between sets, which matches the "20mm training" routine in the Tindeq app and stands in for pick-ups) or one-arm hangs on the gym pulley (`f-oah`), then "One max pull" (`f-max`, `action: "tindeq-test"` adds a button that opens the Tindeq test sheet). The max pull is saved as a normal 20mm test, which is what sets the next targets.

- `track: true` with `hands: ["Left", "Right"]` logs each hang with the hand (left first; the next hang defaults to the other hand), and `loadLabel` renames the weight box, here "Help from the pulley (kg)". Hangs are saved as `setLog` rows with a `hand` field.
- `optional: true` on an exercise means it can be ticked but never has to be: pinch lifts are optional while there is no block, so Weakness is done once heel hook raises, face pulls and Y's to I's are ticked. The open hand drag is also optional and lives in the Finger session (gym only); its id is still `w-drag` so earlier ticks stay linked.
- Tension Board climbs are still logged in the Tension Board app and sent to Claude as screenshots; Claude adds them and ticks the lists.
