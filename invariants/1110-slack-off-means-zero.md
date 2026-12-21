1110. **The Slack line off means zero** (`slack-off-means-zero`). The Slack line (feature `slack`, Display
   `enable_slack`) starts off, per machine (its tokens live on the host that connected it, so the switch is never copied
   to another host). While it is off, Settings' Slack section is its switch and nothing reads the line's status
   (`client/slack-settings.tsx` asks `useFeature("slack")` first), agents are not offered `slack_status`, `slack_act` or
   `slack_send` (a call by name gets the switch's words), and the worker never loads `server/slack*.ts`, reads `slack/`
   or calls Slack: the line is built only behind `gate("slack:run")`. Turning it on (Settings, `set_feature slack`, or a
   Display write from another device) starts the Socket Mode connection when the tokens are there; turning it off closes
   it. The kept tokens, the member and the counts stay while off.
   A gate that throws answers the feature's own default (`FeatureSwitches.gateOrDefault`), never "on": the Slack line
   stays off and loads nothing when its switch can't be read (2026-12-21; the worker's gate was `.catch(() => true)`).
   2026-12-20, Tom: "is it possible to have the telegram assistant experience in slack instead?" (Q341 = A, build it in
   2.10.0); niche features are configurable and off by default. Guarded by `tests/slack-off.test.ts`,
   `tests/off-means-fully-off.test.ts` and `tests/feature-switches.test.ts`.
