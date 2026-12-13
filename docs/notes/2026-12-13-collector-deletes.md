# Narrow collector deletion privileges

The collector still writes and upserts all admitted families. Remove DELETE on battle, battle_participant, api_receipt, api_payload and gateway during role reconciliation. Keep rollup, fetch cache and automatic clan-follow deletion. A scratch role runs admissions, repeats, fresh upserts, fetch failures and negative probes after two reconciliations.

Check permission failures and collector admissions through a scheduled cycle. Restore the previous policy only through a corrective platform deploy on green main. Follow the documented staged rollback if a role cannot serve. No credential rotation is needed for a SQL grant correction.
