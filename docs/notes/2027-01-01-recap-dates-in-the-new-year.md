# 2027-01-01 — A 2026 recap read in 2027 repeated its year

The first checks to run in 2027 UTC failed in three places on unchanged
code. The one time format (`packages/ui/src/time.ts`) adds the year to a day
in another year, which is right on a page that could mean any year, and every
fixture date had just become one.

- **The year recap.** Its page is headed by its year and its cards say "Since
  Mar 3". From midnight UTC a 2026 recap said "Since Mar 3 2026" on every
  card. `shortDay` now takes the recap's year and leaves that year out; a day
  in any other year keeps its own. The clan's recap uses the same helper. Its
  test reads the page in 2026, 2027 and 2028.
- **Two web tests** (`app.test.jsx`, `email-page.test.jsx`) expected a date
  without its year. The app was right, so each now sets today's date.
- **`clans_standings`'s test** expected `recorded_since` to start with 2026,
  on a date seeded from the clock. It now expects a date.

The same pull request moves two development packages past new advisories that
failed `npm audit`: `js-yaml` 4.3.3 and `ws` 8.23.4. Neither ships.
