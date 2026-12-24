1297. **A hidden read is no size** (`a-hidden-read-is-no-size`). A size `onLayout` gives as 0 by 0 was read while the
   screen was hidden, and is ignored: on web the size is read a moment after the browser reports a change, and when the
   screen is hidden for just that moment no report follows to correct it. Kit's `Button` and `WholeOrNone` keep the size
   they had. A caption beside a title (Home's version) never takes its height from a measured size: its slot is as tall
   as the row and centres it. 2026-12-23, seen in review pictures: on a busy computer "v2.11.0-beta.0" sat half its
   height below "Home". Guarded by `tests/button-never-cuts-a-word.test.ts`.
