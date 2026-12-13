# Cover a feedback archive interrupted before recording the send

Jobs now reserves the opaque archive key in 0331 before writing a feedback answer. A successful send row takes ownership of the archived body in the same statement. A crash, a skipped retry or removal before recording leaves the key for the hourly sweep, even after the feedback itself disappears. Jobs serializes the producer and sweep. A retry after a committed send cannot requeue its archive for deletion.

No change to Buttondown, consent, eligibility or the queue format. The same bounded cleanup counts include interrupted feedback bodies. Roll back the reservation first and keep the drain for pending keys.
