# Todo

A small todo list. Plain JavaScript, no dependencies, no build step.

```
npm start    # then open http://localhost:5050
npm test
```

| File | Holds |
|---|---|
| `src/tasks.js` | The list itself: add, finish, remove, sort |
| `src/dates.js` | Reads and writes dates, such as "tomorrow" |
| `src/view.js` | Turns tasks into HTML |
| `src/storage.js` | Keeps the list in the browser |
| `src/app.js` | Connects it all to the page |

Dates are kept as `YYYY-MM-DD` text, without a time or a time zone.
