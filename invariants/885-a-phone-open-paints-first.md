885. **The first frame after a load carries only what it shows** (`a-phone-open-paints-first`). On a phone the first
   frame after Follow-up loads is one long task (Paseo decodes and compiles the bundle, the client starts, the sidebar
   renders) with nothing painted in between, so it holds only what that frame draws: a touch layout's list draws
   `FIRST_DRAW_ROWS.touch` rows in its first commit (a phone shows about five; the rest come in the list's next
   batches, below the fold), and work the frame never reads, such as the phone app's timezone report, runs `afterFirstPaint`
   (`shared/first-paint.ts`). 2026-12-16, measured on about 170 workspaces at 4x CPU: the no-paint task was ~1.8 s; the
   developer's ask behind it: "I want the sidebar to load instantly". Guarded by `tests/first-paint.test.ts`.

   885.1. **The developer's clock comes from real use** (`the-clock-comes-from-real-use`). The zone behind the morning
   brief, an agent's "tonight" and the weekly archive review is reported on a press or a key a person made, never
   because the app opened (`client/clock-report.ts`): the first one, then one after the device's zone changed or more than an
   hour after its last accepted report (`CLOCK_AGAIN_MS`), so when another device or a check that clicks set its own zone,
   the device in use wins within the hour. The worker saves only a change. A name it refused isn't sent again. Events a
   page's script made (`isTrusted` false) don't count; browser automation's do. The phone app has no page to hear a
   press on, so there use is the app being in front. The listeners are passive, a press reads the zone at most once a
   minute, a failed report keeps one retry timer, and stop removes all of it. The worker reads the saved zone at start
   and answers before it saves (`server/device-zone.ts`). 2026-12-24: a test browser on a UTC server only opened the
   app, and the developer's clock moved to UTC. Guarded by `tests/clock-from-use.test.ts`.
