-- 0325: a player's year recap can be shared through timeline_share (0294).
--
-- Jamie, 2026-12-06, of the year recap's facts: "we're fine sharing all
-- this... It's the intention." A member shares a player's recap of a
-- year as one opaque /share/<id> link, the same capability a Timeline
-- item gets: no sender, opener or rendered copy is stored, and the
-- public read projects the stored recap's game facts and the player's
-- game name (@elixir-mcp/sharing, publicRecap)
-- (docs/notes/2026-12-06-year-recap-page.md).
--
-- A recap is not a Timeline item, so it has a source of its own,
-- 'recap', naming its subject like a 'game' share (subject_kind and
-- subject_tag set, nothing else), and an item id that names what it
-- shares: yr_<kind>_<tag without its #>_<year>, e.g. yr_player_0PYQ2LG8_2026.
-- One recap is one link, whoever shares it (item_id stays unique).
--
-- Replacing a CHECK is a drop and an add NOT VALID in one file
-- (migration skill, shapes.md; 0284 and 0291 the same). Each new check
-- admits every value the old one did, so nothing stored violates it, and
-- the VALIDATE is left for a later file. The code serving while this
-- commits writes no recap share until the deploy flips.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table timeline_share
  drop constraint timeline_share_item_id_check,
  add constraint timeline_share_item_id_check
    check (item_id ~ '^tl_[0-9a-f]{20}$'
           or item_id ~ '^yr_(player|clan)_[0289PYLQGRJCUV]{3,12}_[0-9]{4}$') not valid,
  drop constraint timeline_share_source_check,
  add constraint timeline_share_source_check
    check (source in ('game', 'people', 'post', 'battle', 'recap')) not valid,
  drop constraint timeline_share_check,
  add constraint timeline_share_check check (
    (source = 'post' and post_id is not null and battle_id is null and subject_tag is null
      and subject_kind is null and account_page_id is null)
    or (source in ('game', 'recap') and post_id is null and battle_id is null
      and subject_kind is not null and subject_tag is not null and account_page_id is null)
    or (source = 'people' and post_id is null and battle_id is null and account_page_id is not null
      and subject_kind is null and subject_tag is null)
    or (source = 'battle' and battle_id is not null and post_id is null
      and subject_kind is null and subject_tag is null and account_page_id is null)
  ) not valid;

comment on column timeline_share.source is
  '0294, widened by 0325: game, people, post, battle, or recap (a subject''s year recap, its item_id yr_<kind>_<tag>_<year>).';
