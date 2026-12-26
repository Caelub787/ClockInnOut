# Clock In N Out

A clock in and out app for small family businesses. It runs in the browser and can be added to your home screen like a normal app.

**The owner** creates a business, adds jobs, invites people, fixes hours, changes pay, makes the weekly schedule and sees every change anyone makes.

**Everyone else** clocks in and out, switches between jobs, fixes their own times, and sees their own hours and pay.

## Put it online

You need a free [Neon](https://neon.tech) account for the database and a free [Render](https://render.com) account for the app.

1. In Neon, make a new project. Click **Connect** and copy the connection string. It starts with `postgresql://`.
2. In Render, click **New**, then **Blueprint**, and pick this repo. It reads `render.yaml` and fills in the settings.
3. When it asks for `DATABASE_URL`, paste the Neon connection string. Then deploy.
4. Open the address Render gives you and make your account. The tables get made on their own the first time it starts.

On iPhone, open it in Safari, tap Share, then **Add to Home Screen**. On Android, open it in Chrome, tap the menu, then **Add to Home screen**.

The free Render plan goes to sleep after about 15 minutes of nobody using it. The next person to open it may wait up to a minute.

## How pay works

| Pay type | What happens |
| --- | --- |
| Hourly | Time worked times the rate, down to the minute |
| Set amount per day | Pays once for each day someone works the job |
| One time for the whole job | Pays each person once, no matter how many days it takes |

* The owner can give any single shift a set amount instead, when adding it or editing it.
* You can give one person a different rate on any job.
* Changing the rate on a job only affects new shifts, unless you check the box to update shifts you have not paid yet.
* A shift belongs to the day it started. Someone who works past midnight on the last day gets paid in that pay period.
* When a pay period ends, the total shows up at the top of the owner's Clock page until it is marked as paid.
* You can pay part of what someone is owed: part of one shift, part of a pay period, or part of everything they are owed. It goes to the oldest shifts first.
* If hours change after you paid, the app shows only the difference.
* The owner's own hours are shown but not counted in what they owe.

## No signal

Clocking in, switching and clocking out all work with no service. The tap is saved on the phone with the real time and sent when the phone has signal and the app is open. Pages that were opened before show the last saved copy.

* Open the app once with signal first, on each phone, and open the business. After that it works offline.
* Fixing times, adding missed shifts, and everything the owner manages still need signal.
* The owner's history shows both the real time and when it was sent.
* If a saved tap can't be used, like when it lands on top of another shift, the app says so and keeps it on screen.

## Someone forgot their password

In Render, open the app, go to **Environment** and copy `RESET_KEY`. Then open `/reset` in the app, type their email, the key and a new password. Keep the key to yourself, since it works on any account.

## Run it on your computer

Needs Node 20.12 or newer.

```
npm install
cp .env.example .env    # then put in your database address
npm run dev
```

Tests need an empty Postgres database, and they wipe it:

```
TEST_DATABASE_URL=postgres://localhost/clock_test npm test
```

## Credits

The sign lettering is Fugaz One by LatinoType, used under the SIL Open Font License. See `licenses/`. The look is a friendly joke. This app has nothing to do with any restaurant.
