-- All supported writers use Friend. Keep the constraint and follow stamp.
set local lock_timeout = '5s';
set local statement_timeout = '20s';

drop trigger claim_watching_compat on claim;
drop function normalize_legacy_watching_claim();
