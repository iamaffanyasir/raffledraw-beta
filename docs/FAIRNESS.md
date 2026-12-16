# How the RHIC Grand Raffle Draw picks its winners

*The Royal Hospital International Congress 2026 · Raffle Draw app developed by Turquoise Technologies · December 2026*

## In short

- **There are no pre-chosen winners.** No list of winners exists before the draw. Each winner is picked by the computer at the moment a staff member presses **DRAW**, never earlier.
- **Nobody can choose who wins.** The DRAW button only starts the draw. It cannot name, prefer or block a person. The staff tablet has no way to pick a winner, and neither does the TV.
- **Everyone in the draw has the same chance.** Each time, the computer picks one person at random from everyone who can still win. Nobody is weighted up or down.
- **You can win only once.** Once someone has been drawn, they are left out of every later draw.

## Who is in the draw

You are in the draw if all three of these are true:

1. **You attended.** Your badge was printed at the congress. The list of names comes straight from the Eventegration registration system, which records every badge print. People who registered but did not come are not in the draw.
2. **Your registration category is included.** Before the draw, the organisers choose which registration categories (roles) take part, for example Physician, Speaker or Allied Health & Nursing. Staff and organiser categories are normally left out.
3. **You have not already been drawn.**

Nothing else matters: not your name, your company, your country or when you registered.

## What happens when DRAW is pressed

1. A staff member presses **DRAW** on the tablet.
2. The tablet asks the raffle's central database to make a draw. The request carries no name and no choice. It only says "draw now".
3. The database takes everyone who can still win at that moment and **picks one at random**, using the database's built-in random number generator. No person makes or influences this choice.
4. The result is saved straight away in the winners list, with a draw number and the time.
5. The TV then plays the animation: the box, the tickets, the unfolding badge. **The animation is a presentation of a result already made.** The ticket you see lifted out does not decide anything, and the animation cannot change the result.

The winner is known to the system at the moment of step 3, and not before. It is not known to anyone in advance, including the staff, the organisers and the developers.

## What staff can and cannot do

| Staff **can** | Staff **cannot** |
|---|---|
| Choose which registration categories take part, before the draw | Pick, add or remove a single person |
| Refresh the attendee list, so people whose badges were printed later are included | See or set who will win next |
| Press DRAW | Change a result after it is made |
| Redraw when the winner is not present (see below) | Make someone more or less likely to win |
| Clear the whole winners list to start a new round (which also lets everyone win again) | Delete or hide a single draw: draws cannot be removed one by one, including redraws |

**If a winner is not present.** If the person called does not come forward, staff can press **Redraw**. The absent winner stays in the winners list, marked **"not here"**, and a new person is picked at random in exactly the same way. Only the latest winner can be redrawn, so an earlier result can never be replaced. Every redraw is visible in the winners list and in its export.

The staff menu is protected by a PIN, and the TV and tablet must be signed in to the raffle account before they can do anything at all.

## Things we want to be open about

- **One entry per registration.** The draw holds one entry per registration. A person registered under two categories, for example as both a Physician and a Speaker, has an entry in each, as long as both categories take part. This is rare. Organisers can avoid it by not entering both categories in the same draw.
- **The list is only as complete as the last refresh.** Someone whose badge is printed after the attendee list was last refreshed is not in the draw until the next refresh. Staff refresh the list just before each draw session.
- **Category choices are made by people.** Which categories take part is the organisers' decision. We recommend announcing it before the draw.
- **The random choice is made by software.** It uses the standard random function of the database (PostgreSQL). It is unpredictable for this purpose, but it is not a certified lottery device.
- **System administrators.** Like any computer system, the people who run the servers have technical access to the database. Every draw is recorded with its time and number, and the record is kept. The recommendations below make any interference visible.

## How anyone can check the draw

We recommend that the organisers:

1. **Announce the rules** before the draw: which categories take part, and that only attendees with a printed badge are included.
2. **Draw in public**, on the TV, with an independent person watching the tablet if possible.
3. **Export the winners list** (staff menu → Winners → Export CSV) straight after the draw and keep it. It shows every draw number, time, winner, category, and any "not here" redraws, in order. **Always export before using Clear winners**, because clearing empties the list.
4. **Keep this document available** to anyone who asks.

## Technical reference

For anyone who wants the detail.

- **Where the choice is made.** In the database, in the function `raffle_draw()` (and `raffle_redraw()` for an absent winner). Both use the same helper, `_raffle_pick_winner()`. `raffle_draw()` takes **no arguments**, so the tablet has nothing to pass except the request itself.
- **The choice, as written in the code:**
  ```sql
  select a.* from raffle_attendees a
  join raffle_roles r on r.role = a.role and r.enabled              -- category is switched on
  where a.active                                                    -- in the latest attendee list (badge printed)
    and not exists (select 1 from raffle_draws d                    -- not drawn before
                    where d.role = a.role and d.attendee_id = a.attendee_id)
  order by random()                                                 -- random order
  limit 1;                                                          -- take the first
  ```
- **No direct changes.** The TV and tablet can only read the raffle tables. Every change, including a draw, goes through these database functions, which enforce the rules above. Row-level security blocks direct writes.
- **One draw at a time.** A lock means two draws can never run at once, and a new draw cannot start while one is still on screen.
- **Attendance.** The attendee list is downloaded from the Eventegration Attendees API with the filter `presence=printed`, so it only contains people whose badge was printed.
- **The source code** is kept in the project repository and can be reviewed on request.
