# ClockInnOut

Family clock in and out PWA. Node, Express and Postgres on the server, plain JavaScript in `public/` with no build step.

## How to work here
* The owner does not want to confirm changes. When a change is made and tested, commit it and push it to GitHub right away.
* Keep wording in the app plain and short. Do not use dashes to separate words or phrases.

## The look
* The name is a joke on a California burger chain. Red, white and yellow, menu board jobs, receipt pay cards, palm trees. Keep the art our own and never copy their real logo.
* New pages should slide in, show a loading state, and respect the reduced motion setting. `render()` in `public/app.js` and the Motion part of `public/style.css` handle this.
* Keep it simple. Hours and pay are one page on purpose. Do not split them or add extra buttons without a good reason.
* This is used on phones. Check pages at 320px wide, keep tap targets at least 44px tall, and never let a page scroll sideways.

## Things to know
* All pay math lives in `server/pay.js`. Do not work out pay anywhere else.
* Times are saved to the minute. Days and pay periods follow the time zone of the business, not the phone.
* Every change to a shift must add a row to `changes` so the owner can see it.
* Never send one worker the pay rate of another worker.
* `npm test` needs `TEST_DATABASE_URL` pointing at an empty Postgres database. It gets wiped.
* Punches must work with no signal. `public/offline.js` saves each one on the phone with a key and the real time, then sends them in order. `/punch` counts each key once. Load pages with `get()` from that file, not `api('GET')`, so they open offline.
* The owner can edit, delete and add shifts for anyone, paid or not, from the Clock and Hours & Pay pages. Workers can only change their own unpaid shifts.
* Payments live on each shift as `paid_cents`, which can be less than what it earned. `splitPayment()` in `server/pay.js` decides which shifts a payment covers.
* A shift can have pay type `shift`, a set amount for that one shift. Jobs can not use it.
