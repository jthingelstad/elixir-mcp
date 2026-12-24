# Sign-in checks your browser first

When you ask for a sign-in email, the page runs a quick Cloudflare check that you’re a person and not a bot. Most of the time you’ll see nothing but "Checking your browser…" for a moment, and now and then a box to tap. Until now Elixir only kept a note of the result. From today a sign-in email is sent only after the check passes.

If the Send button stays held, the page says why. It usually means something on your device is blocking the check: try turning off a content blocker for Elixir, or use another browser.
