1070. **A failed send reconciles with the server** (`a-failed-send-reconciles-with-the-server`). An answer's send that
   throws (a lost or timed-out reply, a dropped connection) is never "not sent" on the client's own say. Every answer
   path (the question card's Send and Retry, the brief card's answers and Done, the row chips) sends through
   `sendAnswerChecked` (`client/pending-answers.ts`). It reads the server's copy (`useAnswerRead`) and decides with
   `answerLanded` (`shared/optimistic-answers.ts`): this answer recorded is a success; answered otherwise or withdrawn
   is the moot refusal; only no answer there, or no read at all, lets the failure stand. Once the server's copy
   settles the answer, the "Not sent" state and its toast go by themselves. That includes a question that left the lite
   list for `settledQuestions` (`settledAnswers`), and a toast carrying `settled` (`ActionSpec`, `client/toast-store.ts`)
   that never shows over a settled answer. Retry never records or sends an answer twice: the worker refuses a second
   record, and the server's copy turns that refusal into "sent". On a phone (360 to 430 px), the failure toast and a
   Needs-you row with two buttons keep their words whole, with the buttons on a line of their own. 2026-12-18, the
   developer on a phone: the worker recorded and delivered a Something else answer within seconds, yet Home kept "Q<n> not
   sent" with Retry, Open and Report this over the Filter workspaces bar, its words clipped; a failed-send row read
   "Fail / ing... / Sen...". Guarded by `tests/optimistic-answers.test.ts` (the lite-list settle, a lost reply over a
   recorded answer, Retry of an answer that landed, the self-clearing toast) and the `answer-lost-reply` scene.
