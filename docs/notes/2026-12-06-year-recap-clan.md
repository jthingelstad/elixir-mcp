# 2026-12-06 — A clan's year, and a week_form run that carries on

The third slice of "Your 2026 in Elixir": a clan's year, computed in the
same nightly run as a player's, read on a **2026** tab in Clan and shared
by the same kind of link. With it, a separable fix to the `week_form` job.
Migration 0326.

## What ships

- **The compute**, `packages/record/src/clan-year-recap.mjs`. The nightly
  `year_recap` run computes players first, then clans, under one deadline
  (`storeYearRecaps`, `CLAN_RECAP_BATCH`), stalest first, in the same
  `year_recap` and `year_recap_attempt` rows with `subject_kind = 'clan'`.
  A clan is any clan an account is in (`account_clan`). No recap below
  four war weeks raced in the year. Inside one, each part has its own
  floor: growth at 30 daily readings, the month strip at three milestones,
  war cards at ten members with war battles, the line for every member
  only when the clan's whole roster was recorded. By hand:
  `{year_recap: {clan_tag}}`.
- **The ladder.** A member's line is the first rung they clear, in a
  fixed order: a trophy milestone, a trophy climb, every war week since
  joining, war decks, cards donated, a promotion, here all year, joined
  this year, new this month, then "with the clan since" (which always
  clears). No superlative and no comparison between members; the page
  lists a group A to Z by game name. A join is an observed join only on or
  after 2026-10-08 and never from the baseline; a member first seen before
  then is "since <day> or before".
- **Awards** come through a new attested-facts reader, `clanAwardsGranted`
  (`award_granted` at clan visibility, 0178), so `attested_fact` keeps its
  two readers.
- **The read**, `GET /api/clan/year?tag=&year=`
  (`services/web-api/src/routes/year-recap.mjs`), an exact route key: Clan's
  `/api/clan/**` family would otherwise answer it 404. Any signed-in person
  may read it, as the facts are shared publicly anyway; `your_part` is added
  only when one of the reader's verified players is a current member. The
  view drops anyone who left since the run, so a leaver is never named.
- **The page**, `apps/web/src/home/ClanYearRecap.jsx`, at `/clan/<TAG>/2026`,
  on the same story as a player's year (`RecapStory`, now exported from
  `YearRecap.jsx`). A card may scroll inside itself on a phone (`scroll`),
  and a tap inside `[data-no-tap]` is the reader's, not Next. The tab shows
  only when Clan's me read names the year (`year_recap`, one statement by
  key, as the player page does).
- **Sharing.** The recap share takes `subject.kind = "clan"`; the item id is
  `yr_clan_<tag>_<year>`. `publicClanRecap` carries the facts without
  `your_part`, the members' game names and the cards' names. The picture
  (`drawClanRecap`) follows ShareClan's layout with a square per war week.
  The signed-out page's join and Follow offer is unchanged.

## What the record cannot say yet

- A clan's total cards donated: the record keeps the clan's
  `donations_per_week`, so the headline is that figure, not a year total.
- Who joined before 2026-10-08: joins were not observed until then.
- A "most" or "best" member: left out by the ladder, not by the record.

## week_form carries on

`week_form_run` (0326) keeps the last player a week's run reached.
`storeWeekForms` saves its place after each batch and on the deadline,
marks the week done at the end, and a retry with no place of its own
resumes where the last run stopped; a finished week starts from the top.
The job still throws on an incomplete run, so the Lambda's own retry is
the one that carries on.

On a phone, an app page's story (the clan's year and the player's year,
never the shared link) is held between the top bar and the tab bar: the
page does not scroll while it is open, Back and Next stay at the foot, every
card scrolls inside itself, and the unofficiality notice closes the last
card in place of the footer the story covers. No card says a zero or a
loss: a count below one, or a number that went down, is left out. The
war-week strip is the war mode's pink with a Colosseum in the accent's
lavender, said in words; gold stays the brand's.
