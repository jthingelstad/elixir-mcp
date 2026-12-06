/** A Follow me link, signed out: what it is and the way in, back to the link
 *  (slice 5's Join Elixir). */
export function FollowInvite({ returnTo, onSignIn }) {
  const back = encodeURIComponent(returnTo);
  return (
    <section
      className="mx-auto mt-8 max-w-[640px]"
      aria-labelledby="follow-invite"
    >
      <p className="eyebrow">Follow me in Elixir</p>
      <h1 className="hero-title" id="follow-invite">
        Follow these players on Elixir
      </h1>
      <p className="lede">
        Elixir is where Clash Royale players follow each other&rsquo;s battles
        and celebrate them. It&rsquo;s free. Join or sign in and you come back
        to this link, ready to follow.
      </p>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <a
          className="btn btn--primary"
          href={`/signin?signup&return_to=${back}`}
        >
          Join Elixir
        </a>
        <button type="button" className="btn" onClick={onSignIn}>
          Sign in
        </button>
        <a className="btn btn--quiet" href="/">
          What is Elixir?
        </a>
      </div>
    </section>
  );
}
