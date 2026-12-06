import { useState } from "react";
import { Icon, Link, Panel, TagText } from "@elixir-mcp/ui";
import { playerHref } from "../lib/player.js";
import { clanPath } from "../clan/lib/base.js";
import { dismissYearCard, yearCardDismissed, yearCardLines } from "./logic.js";

/**
 * "Your 2026 in Elixir is ready" (0327, docs/notes/2026-12-06-year-recap-mail.md):
 * Home's card from the mail day through January, while `GET /api/me/home`
 * carries `year_recap`. Your player's year and your clan's, or, for an
 * account that only follows players (a parent), up to three of theirs by
 * game name. Dismissed per account in this browser.
 */
export function YearRecapCard({ recap, who = null }) {
  const lines = yearCardLines(recap);
  const [gone, setGone] = useState(() =>
    lines ? yearCardDismissed(who, lines.year) : true,
  );
  if (!lines || gone) return null;
  const { year } = lines;
  return (
    <Panel
      title={lines.title}
      pad
      className="kit-spotlight kit-yearcard"
      action={
        <button
          type="button"
          className="btn btn--quiet kit-spotlight__dismiss"
          aria-label="Dismiss"
          onClick={() => {
            dismissYearCard(who, year);
            setGone(true);
          }}
        >
          <Icon name="x" size={18} />
        </button>
      }
    >
      {lines.player ? (
        <p>
          <Link to={`${playerHref(lines.player.tag)}/${year}`}>
            <TagText>{lines.player.name}</TagText>’s {year}
          </Link>
          {lines.player.line ? <> {lines.player.line}</> : null}
        </p>
      ) : null}
      {lines.clan ? (
        <p>
          <Link to={`${clanPath(lines.clan.tag)}/${year}`}>
            <TagText>{lines.clan.name}</TagText>’s {year}
          </Link>
          {lines.clan.line ? <> {lines.clan.line}</> : null}
        </p>
      ) : null}
      {lines.followed.length ? (
        <ul className="kit-yearcard__list">
          {lines.followed.map((f) => (
            <li key={f.tag}>
              <Link to={`${playerHref(f.tag)}/${year}`}>
                <TagText>{f.name}</TagText>’s {year}
              </Link>
              {f.line ? <> {f.line}</> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
