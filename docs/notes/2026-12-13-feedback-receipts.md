# Guard feedback delivery at the relay

Deploy this reader before the stable feedback writer. The relay understands existing feedback answer IDs and uses a dedicated prefix in the existing receipt bucket. A known success acknowledges duplicates. Only a definite rejection releases the claim. A timeout or lost receipt leaves a pending claim, emits feedback_delivery_uncertain on retry and follows the queue's failure path.

Check queue age, failures and unresolved receipts. Inspect transport evidence before any manual disposition. Never retry an uncertain provider acceptance by deleting its claim. Keep this reader until previous writers and queues have drained. No tool response changes.
