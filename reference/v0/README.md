# v0 reference (pre-Vite)

Copies of what `cdn.easysocial.in` served on 2026-11-29 before the Vite rebuild (`es.chat.js`, `es.chat.min.js`,
`es.chat.min.css`; the live site had no `es.chat.css`), with one change to both scripts: business text is set as text
(line breaks as `<br>`) and the button links are used only when they are `https:` links. The markup is otherwise the
same as the live files. Used by `compare.html` to diff the new build against the old widget. Not shipped; delete once
v1 has been live for a while.

Note: the v0 script always adds `https://cdn.easysocial.in/es.chat.min.css`, so `compare.html` also links the local copy.
