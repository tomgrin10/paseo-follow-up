1714. **Reading takes as long as the text** (`reading-takes-as-long-as-the-text`). Text from outside (a message, a
   command and its output, a PR's words, a model's answer, a file) is read in time that grows in step with its length,
   since the worker does nothing else meanwhile. 2027-01-01: a very long run of digits or blank lines in a message
   slowed Follow-up down. Guarded by `tests/reading-takes-as-long-as-the-text.test.ts`.
