# Keep operation answers in the invocation

Only a JSON object reaches the migrate dispatcher. The empty object still runs the deployment ladder. The dispatcher logs a bounded summary even on a refusal or thrown error. Free text and request keys from unknown operations stay out of the summary. Operator responses and the migration readiness check are unchanged.

Check the next normal ops invocation and deployment for outcomes and elapsed time. Restore individual safe counters if needed. Avoid logging responses during recovery.
