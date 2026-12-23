1206. **Everything in Needs you takes a reply** (`everything-in-needs-you-takes-a-reply`). Every kind of Needs-you row,
   every task in Still needed?, every Home row somebody can answer and every card an agent shows has a Reply in the same
   place with the same look (`ItemReplyLink`, `ItemReplyForm`). The words go to the agent that asked, else the
   workspace's main agent, else the Assistant (`replyRecipient`, the one place that decides), with the item's title, kind
   and id. A reply settles an item only where words are its answer: a question, a turn-end card, and a permission,
   whose controls say "Deny and reply" and "Deny and send". Everything else stays, keeps its own button and says "You
   replied". A Home row with no live agent has none while the Assistant is off. `REPLY_ROUTES` is a Record over every
   `NeedItem` kind, so a new kind doesn't compile until it says who answers. Agents do the same with `reply_item`.
   The mark is the workspace's, so it is there after a reload and on another device: on a group of alike asks
   (`groupedNeeds`), on a card in a chat, and beside the reply box of a card opened large (`ReplyMark`). A retry of a
   reply already taken marks the item it was about, never the one that took its place, and a `reply_item` whose confirm
   failed confirms the same plan again, so it never goes twice. An agent Paseo says it doesn't have is not offered a Reply.
   2026-12-22, the developer, after a secret request with no Reply: "it should be possible to reply to everything, every
   needs you item, every custom card". Guarded by `tests/reply-everywhere.test.ts`, which lists every row kind.
