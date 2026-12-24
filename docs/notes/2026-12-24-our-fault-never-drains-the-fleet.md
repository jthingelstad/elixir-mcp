# A fault of ours does not drain the collectors

A collector whose leases expire ten times in a row is drained: it is a black
hole, taking work and answering nothing. When the door itself could not store a
submit it answered 500 and left the lease to expire, and that expiry counted
against the collector too. A broken ingest would have drained every collector
in about half an hour, and each comes back only by hand.

**Now** a submit that reaches the door starts the streak over, whether or not we
could store it. The lease is still held, so the lease cap still slows the fleet
while the fault lasts, and the job is still fetched again. A collector that
goes quiet is drained as before.

Found by reading; it had not happened.
