1008. **Another plugin's card is drawn by Paseo's chat** (`another-plugin-s-card-is-drawn-by-paseo-s-chat`). A Chat
   section reply whose fenced block is in a language Follow-up has no meaning for (`hasForeignFence`,
   `shared/foreign-fence.ts`: any fence language outside `CODE_LANGS`) may be another plugin's card, which only Paseo's
   chat can draw. On a host with `<AgentChat>`, the full Chat section then hands that
   agent's body to `<AgentChat composer={false}>` for the app session, in the same steady height (Paseo's agent line and the empty space under its turn footer cropped inside the box), and reads nothing
   more itself (`chatBodyDrawer`). The peek stays text and the reply box stays Follow-up's. Inside it Follow-up's turn-end card draws nothing (`InChatSection`), so the section opens on the reply. Follow-up never names or
   parses another plugin's fence format. The choice is per agent, read in render from per-agent stores, so a switch
   never draws the previous agent's choice for a commit; a reply the cap cuts keeps the classification of its uncut text,
   false included, so the kept tail never decides alone. It turns back only in the change that draws such replies in Follow-up's own body. 2026-12-17, issue
   #683 (an outside report): a chart card from another plugin showed as its fence source in the reply panel while
   Paseo's chat drew it. The measured cost (slower open, hook feedback shown) is in docs/client.md#chat-section.
   Guarded by `tests/chat-foreign-fence.test.ts`.
