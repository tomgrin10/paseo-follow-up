1020. **A given secret reaches only its file and the client that revealed it** (`a-given-secret-reaches-only-its-file-and-the-revealing-client`).
   A secret an agent gives the developer with a `show_card` block `secret` (server/secret-gives.ts, docs/cards.md#a-secret)
   is read once from the agent's file at show_card and written through the kit's secret store (0600, `source:
   "agent-made"`, owned by the workspace and agent). From then on its value exists only in that store file and in the
   one `follow.secret-reveal` answer to the client that pressed the eye or Copy, held in that block's state while it
   shows.
   - The card records the name and the store's ref (id, path, expiry), never the value; read back, `from` is the
     store's path.
   - The reply carries the path, how to use it by path and to delete the agent's copy; never the value.
   - A refusal (a path rule, a bad value, a cap, a later block) names the secret and the path, never the file's
     contents, and deletes every secret the same call stored.
   - `from` is a regular file of the caller's own (no symlink, no second hard link), UTF-8, 64 KiB or less, inside the
     workspace's folder or the system temp folder.
   - No agent tool reaches `follow.secret-reveal` (a PARITY exemption, invariant 930); the block reads "Expired" once
     the store no longer has it.
   2026-12-17, the 12-16 secret-requests design's "agent gives" part ("the agent gives the developer a secret it made").
   Guarded by `tests/secret-gives.test.ts`: a random canary through show, read-back, reveal and every refusal is found
   only in its store file and the reveal's answer.
