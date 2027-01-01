# The command line

An agent on the same computer reads and writes the same entries the app shows.

- It sends the agent token (`x-agent-token`); the server holds only its hash (`server/src/api/agent.ts`). The token is in `~/.held/calorie/token.txt`, never in git.
- What it adds is marked `Source = 'claude'`. It may not change or delete an entry made in the app without `--force`, which is for when the owner asks.
- A time carries its offset (`2027-01-05T12:30:00-05:00`).

## Commands

`node C:\Users\<you>\.held\calorie\cal.mjs ...`

```
list <date> [--to <date>] [--json]       entries for local day(s), with totals; Claude rows tagged [claude]
get <id> [--json]
add <date> <meal> "<item>" <calories> [--protein N --carbs N --fat N] [--time HH:MM] [--desc "md"] [--confidence low|medium|high]
update <id> [--item --desc --meal --calories --protein --carbs --fat --date --time] [--force]
delete <id> [--force]
water list [date] | add <date> <oz> [--time HH:MM] | delete <id>     what Apple Health holds (as of the last time the app was open) and what was added
approve <DEVICE-CODE>                    approval code for pairing a device
access                                   is the API enforcing? who am I?
```

Meal is breakfast, lunch, dinner, snack or drink. Default times: breakfast
08:00, lunch 12:30, dinner 18:30, snack 15:00, drink 10:00. Omitted macros are
sent as 0; pass real numbers. `CAL_BASE` points it at another server; otherwise `base.txt` beside it says where the tracker is.
