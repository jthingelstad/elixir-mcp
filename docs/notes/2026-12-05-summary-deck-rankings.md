# 2026-12-05 — Share the player summary’s deck statistics

The most-played and best-deck queries in `players_summary` use one SQL
fragment for the 30-day window, eligible battles, and per-deck statistics.
Each query still runs separately with its own ranking and row limit.
The best deck still requires ten decided battles.
