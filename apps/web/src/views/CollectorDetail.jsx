import { useInitialTime, Panel, PageHead, Empty } from "@elixir-mcp/ui";
import { useWrite } from "../client/index.ts";
import {
  ago,
  beatCls,
  Icon,
  Link,
  secsSince,
  WriteError,
  noun,
} from "@elixir-mcp/ui";
import { useState } from "react";
import { api } from "../api.js";
import {
  keys,
  useAdminGateways,
  useGatewayCards,
  useGatewayDetail,
  useInvalidate,
  useMyGateways,
  usePublicStatus,
} from "../lib/queries.js";
import { SignatureBadge } from "../components/ReleaseSignature.jsx";
import { CardPicker } from "../components/CardPicker.jsx";
import { SETTINGS } from "../lib/settings.js";
import { ConfirmAction } from "@elixir-mcp/ui";

/**
 * One collector.
 *
 * TWO CLOCKS, always both. Heartbeat is any contact with the door,
 * including a poll that found no work. Data freshness is the last
 * payload we accepted and recorded. A fresh heartbeat with stale data is
 * an IDLE collector — nothing was due — and an operator reading either
 * clock alone cannot tell idle from broken.
 *
 * Health and share are public, because the fleet's ability to keep up is
 * everyone's business. The machine label, the endpoint mix, the errors
 * and the token belong to the operator: the public name is the Clash
 * Royale card, and the machine name never leaves the owner's surfaces.
 */
function Clocks({ heartbeat, data, now }) {
  const beat = secsSince(heartbeat, now);
  const fresh = secsSince(data, now);
  // Alive on the door, but nothing admitted for a while: the machine is
  // polling and finding no work. Both windows are the same ten minutes
  // the fleet uses to call a collector "behind".
  const idle = beat != null && beat < 600 && fresh != null && fresh > 600;
  return (
    <Panel title="Two clocks" titleAs="div" style={{ marginBottom: "14px" }}>
      <div
        style={{
          padding: "14px 16px",
          display: "flex",
          gap: "26px",
          flexWrap: "wrap",
          alignItems: "flex-start",
        }}
      >
        <span>
          <span
            className="label"
            style={{ display: "block", marginBottom: "5px" }}
          >
            heartbeat
          </span>
          {/* Judged on its own scale: a collector touches the door every
              few seconds and its watchdog exits after five minutes
              without a round trip, so a heartbeat older than that means
              the process is gone rather than idle. */}
          <span
            className={`mono ${beatCls(beat)}`}
            style={{ display: "block", fontSize: "15px" }}
          >
            {ago(heartbeat, now)}
          </span>
        </span>
        <span>
          <span
            className="label"
            style={{ display: "block", marginBottom: "5px" }}
          >
            data freshness
          </span>
          <span
            className="mono"
            style={{ display: "block", fontSize: "15px", color: "var(--ink)" }}
          >
            {ago(data, now)}
          </span>
        </span>
        <span
          style={{
            flex: "1 1 240px",
            fontSize: "12.5px",
            color: "var(--ink-faint)",
            textWrap: "pretty",
          }}
        >
          {idle
            ? "Checking in with nothing to fetch. That is idle, not broken."
            : "Both clocks matter: a fresh heartbeat only says the machine is alive."}
        </span>
      </div>
    </Panel>
  );
}

/** Fetches per hour over the last day. Inline bars, no library — the
 *  same approach the capture charts use. A day with no fetches is a real
 *  zero on the axis, not a gap to compress. */
function Hours({ daily }) {
  const rows = (daily ?? []).slice(-30);
  const max = Math.max(...rows.map((d) => d.fetches), 1);
  if (rows.length === 0) return null;
  return (
    <Panel
      title="Fetches per day"
      titleAs="div"
      action={
        <span className="footnote ml-auto font-normal">
          last {rows.length} {noun(rows.length, "day")} · UTC
        </span>
      }
      style={{ marginBottom: "14px" }}
    >
      <div
        style={{
          padding: "18px 16px",
          display: "flex",
          alignItems: "flex-end",
          gap: "4px",
          height: "104px",
        }}
      >
        {rows.map((d) => (
          <span
            key={d.day}
            title={`${d.day} · ${d.fetches} fetches${d.rejected ? `, ${d.rejected} rejected` : ""}`}
            style={{
              flex: "1 1 0",
              height: `${Math.max(2, (d.fetches / max) * 100)}%`,
              background: "var(--accent)",
              borderRadius: "3px 3px 0 0",
              minWidth: "4px",
            }}
          />
        ))}
      </div>
    </Panel>
  );
}

/**
 * What an admin may do to this collector, on the collector's own page.
 *
 * Lifecycle is forward-only — pending → probation → active → draining →
 * probation — so exactly one move is offered, named for what it does,
 * with revoke beside it. A member's raise lands pending, and moving it
 * to probation is the owner's approval (2026-11-23); its first admitted
 * fetch then makes it active.
 * Provisioning stages a token server-side for the operator's one-time
 * reveal, which is why it reports rather than silently refreshing.
 */
function Operations({ g, staged, setStaged, reload }) {
  // Drain, retire, revoke: a refusal says so beside the buttons, and
  // the record refetches only after one that took (review 2026-09-27
  // §7.5).
  const lifecycle = useWrite(api.adminGatewayAction, {
    invalidate: () => reload(),
  });
  const next = {
    pending: "probation",
    probation: "activate",
    active: "drain",
    draining: "probation",
  }[g.status];
  // Draining goes BACK to probation: it has been active, and the word
  // says so. Pending goes forward into it, and that is the approval.
  const label = {
    probation: g.status === "draining" ? "Back to probation" : "Approve",
    activate: "Activate",
    drain: "Drain",
  }[next];

  return (
    <Panel
      title="Operations"
      titleAs="div"
      action={<span className="caveat ml-auto">admin</span>}
      style={{ marginBottom: "14px" }}
    >
      <dl className="fields" style={{ margin: 0 }}>
        <dt>machine</dt>
        <dd className="mono">{g.name}</dd>
        <dt>state</dt>
        <dd>{g.status}</dd>
        <dt>version</dt>
        <dd className="mono">{g.last_seen_sha ?? "—"}</dd>
        {/* 0184: what the collector says it runs, against the named
            release's signed hash. Absent on an older hub or client. */}
        <dt>release</dt>
        <dd>
          <SignatureBadge state={g.signature ?? "unverified"} />
        </dd>
        <dt>binary</dt>
        <dd className="mono break-all">{g.binary_sha256 ?? "not reported"}</dd>
        <dt>trusts</dt>
        <dd className="mono break-all">
          {g.release_key_fingerprints ?? "not reported"}
        </dd>
      </dl>
      <div
        style={{
          padding: "12px 16px",
          display: "flex",
          gap: "10px",
          alignItems: "center",
          flexWrap: "wrap",
          borderTop: "1px solid var(--line-soft)",
        }}
      >
        {next && (
          <button
            className="btn btn--sm"
            disabled={lifecycle.busy}
            onClick={() => {
              setStaged(null);
              lifecycle.run(g.gateway_id, next);
            }}
          >
            {label ?? next}
          </button>
        )}
        {g.status !== "revoked" && (
          <ConfirmAction
            label={g.status === "pending" ? "Turn down" : "Revoke"}
            title="Revoke this collector?"
            body="Its token stops working for good, and it never fetches again. The operator can ask again with a new collector."
            confirm="Revoke"
            run={() => api.adminGatewayAction(g.gateway_id, "revoke")}
            onDone={() => reload()}
          />
        )}
        {g.status !== "revoked" && (
          <button
            className="btn btn--sm"
            onClick={async () => {
              const r = await api.adminGatewayAction(
                g.gateway_id,
                "provision_token",
              );
              setStaged(
                r.ok
                  ? { ok: true }
                  : { error: r.data?.error ?? `HTTP ${r.status}` },
              );
              reload();
            }}
          >
            Stage a token
          </button>
        )}
        {staged?.ok && (
          <span className="caveat">
            Token staged, the operator reveals it once, on their own page.
          </span>
        )}
        {staged?.error && (
          <span className="field-error" style={{ margin: 0 }}>
            {staged.error}
          </span>
        )}
        <WriteError error={lifecycle.error} className="field-error m-0" />
      </div>
    </Panel>
  );
}

/**
 * The operator's own card, and the means to change it. Collectors
 * raised before the pick existed were dealt a card at random (0019), so
 * the record is where a favourite gets chosen after the fact. The card
 * is the public name, so a change moves this page's address with it.
 */
function YourCard({ own, navigate, home }) {
  const [open, setOpen] = useState(false);
  // The card list is read when the picker opens, not before.
  const cardsQuery = useGatewayCards({ enabled: open });
  const cards = cardsQuery.data?.cards ?? [];
  const [pick, setPick] = useState(own.card_name ?? "");
  const [note, setNote] = useState("");
  const invalidate = useInvalidate();
  return (
    <Panel
      title="Your card"
      titleAs="div"
      action={
        <button
          className="btn btn--sm ml-auto"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Keep it" : "Change"}
        </button>
      }
      style={{ marginBottom: "14px" }}
    >
      <div style={{ padding: "12px 16px" }}>
        {!open ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              fontSize: "13.5px",
              color: "var(--ink-dim)",
            }}
          >
            {own.card_icon && (
              <img
                src={own.card_icon}
                alt=""
                style={{ height: "26px", borderRadius: "3px" }}
              />
            )}
            <span>
              This collector is{" "}
              <strong style={{ color: "var(--gold)" }}>
                {own.card_name ?? "not named yet"}
              </strong>{" "}
              its public name on every collectors page.
            </span>
          </div>
        ) : (
          <>
            <CardPicker
              cards={cards}
              value={pick}
              onChange={setPick}
              current={own.card_name}
            />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "9px",
                marginTop: "10px",
              }}
            >
              <button
                className="btn btn--primary"
                disabled={!pick || pick === own.card_name}
                onClick={async () => {
                  const r = await api.pickGatewayCard(own.gateway_id, pick);
                  if (r.ok) {
                    navigate(`${home}/${encodeURIComponent(r.data.card)}`);
                  } else {
                    setNote(r.data?.message ?? "Could not change that.");
                    invalidate(keys.gatewayCards);
                  }
                }}
              >
                Make it {pick || "…"}
              </button>
              {note && <span className="footnote">{note}</span>}
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

/**
 * The operator's own token, staged again: the one staged at the raise
 * lapsed after 72 hours unclaimed (a request can wait longer than that
 * for approval), or the machine's copy is lost. A new one replaces the token the machine
 * holds, so the click is a confirm, and the page then offers the
 * one-time reveal above.
 */
function NewToken({ own }) {
  const invalidate = useInvalidate();
  return (
    <Panel
      title="Collector token"
      titleAs="h2"
      action={
        <ConfirmAction
          label="Replace the token"
          title="Replace the collector token?"
          body="The token your machine holds stops working the moment you stage a new one. It stops fetching until you paste the new one in."
          confirm="Replace the token"
          run={() => api.gatewayToken(own.gateway_id)}
          onDone={(r) => {
            if (r?.ok) invalidate(keys.gateways);
          }}
        />
      }
    >
      <div className="panel__body">
        Lost the token, or let 72 hours pass before revealing it? Stage a new
        one here. The token your machine holds stops working the moment you
        stage a new one.
      </div>
    </Panel>
  );
}

/** `home` is the frame this page is read in: Settings' Collectors, the one
 *  address a collector has (its /console/status twin folded 2026-11-12). */
export function CollectorPage({
  id,
  navigate,
  me,
  home = `${SETTINGS}/collectors`,
}) {
  // Stamped once per load rather than read during render:
  // a clock read while rendering makes every re-render a new answer.
  const [now] = useInitialTime();
  const status = usePublicStatus().data ?? null;
  const mine = useMyGateways().data?.gateways ?? null;
  const [revealed, setRevealed] = useState("");
  // The admin row for this collector, when the reader is one. The fleet
  // list used to carry ten columns and every action inline; the actions
  // live here now, on the record, where what you are acting on is on
  // screen (2026-09-10).
  const fleetQuery = useAdminGateways({ enabled: Boolean(me?.is_admin) });
  const fleet = fleetQuery.data?.gateways;
  const [staged, setStaged] = useState(null);
  const invalidate = useInvalidate();
  const loadFleet = () => invalidate(keys.adminGateways);

  const name = id ? decodeURIComponent(id) : null;
  const pub = status?.collectors?.find((c) => c.name === name);
  const own = (mine ?? []).find((g) => (g.card_name ?? g.name) === name);
  const admin = (fleet ?? []).find((g) => (g.card_name ?? g.name) === name);

  const detail = useGatewayDetail(own?.gateway_id).data ?? null;

  // An admin's fleet row is the only one a request waiting for approval
  // has for anyone but its operator: it is off the public list
  // (2026-11-23), so the page waits for the fleet before saying there is
  // no such collector, and draws from that row.
  if (!status || mine === null || (me?.is_admin && fleetQuery.isPending))
    return <p className="text-ink-faint">Loading…</p>;

  if (!pub && !own && !admin)
    return (
      <>
        <div className="page__crumb">
          <Link to={home}>
            <Icon name="chevron-left" size={16} />
            Collectors
          </Link>
        </div>
        <Empty title="No collector by that name">
          Collectors are named for a Clash Royale card. A drained one keeps its
          name, but stops appearing on the collectors page.
        </Empty>
      </>
    );

  const beat = secsSince(pub?.last_heartbeat_at, now);
  const status_ = pub?.status ?? own?.status ?? admin?.status ?? "unknown";
  const lastSuccess =
    pub?.last_success_at ?? own?.last_success_at ?? admin?.last_success_at;
  const behind = status_ === "active" && (beat == null || beat > 600);
  const tone = status_ !== "active" ? "warn" : behind ? "warn" : "ok";
  const env = revealed
    ? `CR_API_TOKEN=your-clash-royale-key\nELIXIR_API_TOKEN=${revealed}`
    : "";

  return (
    <>
      <div className="page__crumb">
        <Link to={home}>
          <Icon name="chevron-left" size={16} />
          Collectors
        </Link>
      </div>
      <PageHead
        title={name}
        sub={
          <>
            {own
              ? `Yours, on ${own.name}`
              : `Run by ${pub?.operator ?? admin?.owner_player_name ?? "an operator"}`}
            {detail?.gateway?.last_seen_sha
              ? ` · ${detail.gateway.last_seen_sha.slice(0, 7)}`
              : ""}
            {pub?.signature && (
              <>
                {" "}
                <SignatureBadge state={pub.signature} />
              </>
            )}
          </>
        }
        aside={
          <span className={`chip chip--${tone} ml-auto`}>
            <span className="chip__dot" />
            {status_ === "pending"
              ? "Waiting for approval"
              : status_ !== "active"
                ? status_[0].toUpperCase() + status_.slice(1)
                : behind
                  ? "Behind"
                  : "Active"}
            , last fetch {ago(lastSuccess, now)}
          </span>
        }
      />

      {admin && (
        <Operations
          g={admin}
          staged={staged}
          setStaged={setStaged}
          reload={loadFleet}
        />
      )}

      {own && (
        <div className="stats" style={{ marginBottom: "14px" }}>
          <div className="stats__cell">
            <div className="label">Earns</div>
            <div className="stats__value">
              {status_ === "active" ? "Family limits" : "Nothing now"}
            </div>
            <div className="stats__note">
              {status_ === "active"
                ? "while active. A limit granted above it stands."
                : "Family limits again once it is active."}
            </div>
          </div>
          <div className="stats__cell">
            <div className="label">Fetches</div>
            <div className="stats__value">
              {Number(own.fetches_24h ?? pub?.fetches_1h ?? 0).toLocaleString()}
            </div>
            <div className="stats__note">
              {own.fetches_24h != null ? "last 24 hours" : "last hour"}
            </div>
          </div>
        </div>
      )}

      {own && (
        <YourCard
          key={own.gateway_id}
          own={own}
          navigate={navigate}
          home={home}
        />
      )}

      {own && status_ === "pending" && (
        <div className="callout callout--warn mb-[14px]">
          <Icon name="circle-dashed" size={17} />
          <span>
            Waiting for approval. Every collector is reviewed before it starts,
            and this one fetches nothing until it is approved. There is nothing
            more you need to do. You can set the machine up now with the token
            below, and it starts working once it is approved.
          </span>
        </div>
      )}

      {status_ === "draining" && (
        <div className="callout callout--warn" style={{ marginBottom: "14px" }}>
          <Icon name="circle-dashed" size={17} />
          <span>
            Draining. It keeps its name and its place, and earns nothing until
            it is active again. Bring it back; it&rsquo;s on trial until its
            first fetch.
          </span>
        </div>
      )}

      <Clocks heartbeat={pub?.last_heartbeat_at} data={lastSuccess} now={now} />

      {own?.provision_ready && !revealed && (
        <Panel
          title="Collector token"
          titleAs="div"
          action={
            <span className="footnote ml-auto font-normal">
              Staged, waiting for you
            </span>
          }

          style={{ marginBottom: "14px", borderColor: "var(--line-strong)" }}
        >
          <div
            style={{
              padding: "14px 16px",
              display: "flex",
              alignItems: "center",
              gap: "14px",
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                fontSize: "13.5px",
                color: "var(--ink-dim)",
                maxWidth: "52ch",
                textWrap: "pretty",
              }}
            >
              We show it once and never again, so reveal it when you are at the
              machine.
            </span>
            <button
              className="btn btn--selected ml-auto"
              onClick={async () => {
                const r = await api.gatewayEnv(own.gateway_id);
                if (r.ok) setRevealed(r.data.env.trim());
              }}
            >
              Reveal once
            </button>
          </div>
        </Panel>
      )}

      {revealed && (
        <section className="code" style={{ marginBottom: "14px" }}>
          <div className="code__head">
            <span className="label">collector token</span>
            <span className="footnote">
              Copy it now. We can&rsquo;t show it again.
            </span>
            <button
              className="btn btn--sm ml-auto"
              onClick={() => navigator.clipboard?.writeText(env)}
            >
              Copy
            </button>
          </div>
          <pre className="code__body">{env}</pre>
          <div className="panel__foot">
            Paste it into the collector&rsquo;s <code>.env</code> with your own
            Clash Royale key beside it. We kept only its hash. If you lose it,
            stage a new one on this page, which invalidates this one.
          </div>
        </section>
      )}

      {own && !own.provision_ready && !revealed && own.status !== "revoked" && (
        <NewToken own={own} />
      )}

      {own && <Hours daily={detail?.daily} />}

      {own ? (
        detail?.endpoints_7d?.length > 0 && (
          <Panel title="What it fetched" titleAs="div">
            <div style={{ padding: "6px 0" }}>
              {detail.endpoints_7d.map((e) => {
                const top = Math.max(
                  ...detail.endpoints_7d.map((x) => x.fetches),
                  1,
                );
                return (
                  <div
                    key={e.endpoint}
                    style={{
                      padding: "10px 16px",
                      display: "flex",
                      alignItems: "center",
                      gap: "14px",
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        flex: "0 0 128px",
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        color: "var(--ink-body)",
                      }}
                    >
                      {e.endpoint}
                    </span>
                    <span className="meter" style={{ flex: "1 1 auto" }}>
                      <span
                        className="meter__fill"
                        style={{
                          display: "block",
                          width: `${(e.fetches / top) * 100}%`,
                        }}
                      />
                    </span>
                    <span
                      className="mono"
                      style={{
                        flex: "0 0 60px",
                        textAlign: "right",
                        color: "var(--ink)",
                      }}
                    >
                      {e.fetches.toLocaleString()}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="panel__foot">
              Seven days. The server chooses what each collector fetches. A
              collector never picks its own targets.
            </div>
          </Panel>
        )
      ) : (
        <Panel>
          <div className="panel__body" style={{ color: "var(--ink-dim)" }}>
            Health and share are public. Endpoint mix, errors and the machine
            label belong to the operator.
          </div>
        </Panel>
      )}
    </>
  );
}
