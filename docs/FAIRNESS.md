# How the RHIC Grand Raffle Draw picks its winners

*The Royal Hospital International Congress 2026 · Raffle Draw app developed by Turquoise Technologies · December 2026*

## In short

- **There are no pre-chosen winners.** No list of winners exists before the draw. Each winner is picked at the moment a staff member presses **DRAW**, never earlier.
- **Nobody can choose who wins.** The DRAW button only starts the draw. It cannot name, prefer or block a person. The staff tablet has no way to pick a winner, and neither does the TV.
- **Everyone in the draw has the same chance.** Each time, one person is picked at random from everyone who can still win. Nobody is weighted up or down.
- **One person, one entry. You can win only once.** Someone registered in two ways (for example as a physician and in a workshop) has one entry. Once someone has been drawn, they are left out of every later draw.
- **Anyone can check it afterwards.** The draw uses a public random number that nobody can know in advance, and the raffle publishes everything needed to redo each draw and get the same winner.

## Who is in the draw

The list comes straight from the Eventegration registration system, through its Raffle Draw API, which applies the organiser's rules before sending any name. You are in the draw in either of these two ways:

- **Conference attendee:** your registration is **confirmed** (payment successful, or accepted for organisers), your **badge was printed** at the congress, and your registration category is included. Before the draw, the organisers choose which categories (roles) take part, for example Physician, Speaker or Allied Health & Nursing.
- **17 December workshop attendee:** your workshop registration is **confirmed**. No printed badge is needed. The organisers can include or leave out each 17 December workshop.

In both cases you must not have been drawn already. Pending, failed, cancelled or rejected registrations are never included, and someone who paid after their badge was printed joins the list at the next refresh.

Nothing else matters: not your name, your company, your country or when you registered.

## What happens when DRAW is pressed

1. **The list is locked.** Before the first draw, everyone who can win is written down as a list of registration numbers, in a fixed order, and given a **fingerprint**: a 64-character code (SHA-256) computed from the list. If even one person were added or removed, the fingerprint would be completely different. The TV shows the first 16 characters from that moment on, so the audience and any witness can note them before anyone is drawn.
2. **A staff member presses DRAW** on the tablet. The request carries no name and no choice. It only says "draw now".
3. **The raffle waits for a public random number.** It takes the next number published by **drand** (drand.love), a public randomness service run by a network of universities and companies called the League of Entropy. drand publishes a new number every 3 seconds, signed by the network. The number used is always one published *after* the list was locked and after DRAW was pressed, so nobody (staff, organisers or developers) can know it beforehand.
4. **A fixed rule turns the number into a winner.** The people still in the locked list are counted. The random number and the draw number are run through SHA-256 again, and the result, divided by the number of people left, gives a remainder. The person at that position in the list is the winner. The same number always gives the same winner, so anyone can redo it.
5. **The result is saved straight away** with its draw number, its time, the drand round and its random number.
6. **The TV plays the animation**: the box, the tickets, the unfolding badge. **The animation is a presentation of a result already made.** The ticket you see lifted out does not decide anything, and the animation cannot change the result.

## What staff can and cannot do

| Staff **can** | Staff **cannot** |
|---|---|
| Choose which registration categories take part, before the list is locked | Pick, add or remove a single person |
| Refresh the attendee list before locking, so people whose badges were printed later are included | Change the locked list once a winner has been drawn from it |
| Lock the list early, so a witness can note the fingerprint | Choose or influence the random number |
| Press DRAW | See or set who will win next |
| Redraw when the winner is not present (see below) | Change a result after it is made |
| Clear the whole winners list to start a new round (which also unlocks the list) | Delete or hide a single draw, including redraws |

**If a winner is not present.** If the person called does not come forward, staff can press **Redraw**. The absent winner stays in the winners list, marked **"not here"**, and a new person is picked from the same locked list with a new public random number, in exactly the same way. Only the latest winner can be redrawn, so an earlier result can never be replaced. Every redraw is in the winners list and in the audit file.

The staff menu is protected by a PIN, and the TV and tablet must be signed in to the raffle account before they can do anything at all.

## Things we want to be open about

- **How one person is recognised.** A person who appears in more than one list is recognised by their email address, as the organiser's guide recommends. The raffle turns each email into a one-way code and never stores the email itself. Their conference entry is kept over a workshop entry. Two registrations with different email addresses count as two people.
- **The list is only as complete as the last refresh.** Someone whose badge is printed after the attendee list was last refreshed is not in the draw. Staff refresh the list just before locking it.
- **Category choices are made by people.** Which categories take part is the organisers' decision. We recommend announcing it before the draw.
- **A draw that is started again would be visible.** Someone with access to the servers could, in theory, try to make a draw and throw it away. Every draw is saved with its draw number the moment it is made, and the drand rounds used for one locked list must come one after another, so a missing draw number or a gap would show in the audit file. A witness watching the TV also sees every draw.
- **Provably fair mode can be switched off** in the staff settings, for example if the internet is down and drand cannot be reached. Then the database picks the winner with its built-in random function (see the technical reference). That is still random, but it cannot be checked afterwards. The TV shows "Provably fair" with the fingerprint only when the mode is on.

## How anyone can check the draw

1. **Note the fingerprint.** Before the first draw, write down the 16 characters shown at the bottom left of the TV after "FINGERPRINT". A witness certificate for this is provided (*RHIC-Raffle-Witness-Certificate.pdf*).
2. **Get the audit file.** After the draw, staff open the staff menu, go to **Winners** and press **Download audit file**. It contains the locked list (registration numbers only, no contact details), its fingerprint, and for each draw the drand round, its random number and its signature.
3. **Check it in any browser.** Open **verify.html** on the raffle website and choose the audit file. The page downloads the public random numbers from drand itself, redoes every draw by the fixed rule and shows a green tick for each one that matches. It sends nothing anywhere.
4. **Compare.** The fingerprint on the check page must start with the 16 characters noted from the TV, and the winners must be the people who were announced.

We also recommend that the organisers announce the rules before the draw, draw in public with an independent witness, and **always download the audit file before using Clear winners**, because clearing empties the list.

## Technical reference

For anyone who wants the detail.

- **Where it happens.** The draw is made by the Edge Function `fairdraw`, which fetches the drand round, and the database functions `raffle_fair_prepare()` and `raffle_fair_draw()` in `supabase/migrations/0005_fair_draw.sql`. Only that server function may call them; the tablet cannot pass in a number of its own.
- **The random number.** drand *quicknet* (a round every 3 seconds since 23 August 2023). The round used is the first one at least half a second after both the list lock and the DRAW request, and later than every round already used for that list. The database refuses a round from before the lock, a round more than 60 seconds old, a reused round, and a number that does not match its signature (for quicknet, the number is the SHA-256 of the signature).
- **The rule, as written in the code:**
  ```text
  list   = every key "role:registration-id" in the locked list, sorted by byte
  left   = list minus everyone already drawn from it (winners and "not here")
  n      = number of people in left
  index  = SHA-256("<drand randomness>:<draw number>"), read as one number, modulo n
  winner = left[index]                                     (counting from 0)
  fingerprint = SHA-256(list joined by newlines)
  ```
- **The same rule twice.** It is written once in SQL (`0005_fair_draw.sql`) and once in JavaScript (`fair.js`), which **verify.html** uses. Both give the same winner for the same file.
- **If provably fair mode is off**, the database picks with `order by random() limit 1` over everyone who can still win (`_raffle_pick_winner()`).
- **No direct changes.** The TV and tablet can only read the raffle tables. Every change, including a draw, goes through database functions that enforce the rules above. Row-level security blocks direct writes.
- **One draw at a time.** A lock means two draws can never run at once, and a new draw cannot start while one is still on screen.
- **Attendance and payment.** Conference lists are downloaded from the Eventegration Raffle Draw API with `presence=printed` and `confirmed=true`; workshop lists with `confirmed=true`. The raffle stops if any list does not come back marked `"confirmed": true`.
- **One entry per person.** Each email becomes an HMAC-SHA-256 code with a secret key kept on the server. Entries with the same code are merged before the list is locked, so the locked list has one key per person.
- **Data protection.** Only name, designation, company and country are kept, plus the code above. After the event, staff can delete all attendee data from the tablet (Roles → Delete attendee data); the winners list is kept.
- **The source code** is kept in the project repository and can be reviewed on request.
