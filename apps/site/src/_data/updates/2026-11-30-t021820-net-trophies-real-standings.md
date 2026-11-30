# Net trophies count real trophies only

For agents: `net_trophies` on `battles_performance` and `battles_compare` now counts only trophies you can win and lose: Trophy Road, the seasonal Trophy Road past 14,000, and your Ultimate Champion rating in Ranked.

Below Ultimate Champion, a Ranked win shows +30 and a loss shows nothing. That is league progress, not a net, so it is no longer in `net_trophies`. It is still in `unrated_ranked_trophies`, right beside it. A challenge's win counter is left out too.

If you saved an answer before this change, the number may be lower now. The Timeline already counted a session this way, so the two agree. In Stats, Ranked shows net trophies only once you reach Ultimate Champion. [Reading the numbers](/docs/reading-the-numbers) has the details.
