# ClockInnOut

Family clock in and out PWA. Node, Express and Postgres on the server, plain JavaScript in `public/` with no build step.

## How to work here
* The owner does not want to confirm changes. When a change is made and tested, commit it and push it to GitHub right away.
* Keep wording in the app plain and short. Do not use dashes to separate words or phrases.

## Things to know
* All pay math lives in `server/pay.js`. Do not work out pay anywhere else.
* Times are saved to the minute. Days and pay periods follow the time zone of the business, not the phone.
* Every change to a shift must add a row to `changes` so the owner can see it.
* Never send one worker the pay rate of another worker.
* `npm test` needs `TEST_DATABASE_URL` pointing at an empty Postgres database. It gets wiped.
