/**
 * The sync's database connection, one per invocation. A connection the
 * server ends (a restart, a failover) emits `error` on the client, and
 * with no listener Node ends the process: on 2026-12-02 a restart did
 * that between a wake's work and its answer to the queue, so the whole
 * batch came back for a wake already run. With a listener the wake in
 * hand fails its query, is retried by itself, and the rest stand.
 * The error's class only is logged, as everywhere in this log.
 */
export function makeConnect(Client, connectionString) {
  return async function connect() {
    const db = new Client({ connectionString });
    db.on("error", (err) =>
      console.error("timeline_db_lost", err?.code ?? err?.name ?? "error"),
    );
    await db.connect();
    return db;
  };
}
