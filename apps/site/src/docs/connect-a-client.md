---
slug: connect-a-client
title: "Connect a client, step by step"
description: "How to connect Claude, Claude Code, ChatGPT or any MCP client to Elixir, one step at a time."
section: connect
order: 2
navTitle: "Connect a client, step by step"
icon: plug
lede: "Add Elixir to Claude, ChatGPT or another AI app. You sign in once."
demo: true
---

# Connect a client, step by step

## Connect

The endpoint is the same for every client:

```
https://elixir.poapkings.com/mcp
```

You sign in with your email the first time, then choose what the app may do. Apps
start with reading only. You can change that later in
[Settings › Connections](/settings/connections).

### Claude.ai

1. **Settings → Connectors → Add custom connector.**
2. Name it `Elixir` and paste `https://elixir.poapkings.com/mcp`. Leave the OAuth
   boxes empty.
3. Click **Connect**. Enter your email, then the six-digit code we send you, and
   approve.
4. Turn on Elixir in the tools menu of a chat and ask it something.

If Claude is missing new tools after an Elixir update, disconnect and connect again.

### Claude Desktop

Follow the same steps as Claude.ai. You don't need to edit
`claude_desktop_config.json`.

### Claude Code

```
claude mcp add --transport http elixir https://elixir.poapkings.com/mcp
```

Then run `/mcp`, choose `elixir` and **Authenticate**. Add `--scope user` to the
command to have it in every project.

### ChatGPT

If your workspace allows custom MCP apps, add the address above with OAuth, connect
your account, and turn the app on in a chat.

If new tools are missing, a workspace admin can open the app in Workspace settings,
select **Refresh**, and publish the new ones.
[OpenAI's guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

### Any MCP client

Your client needs: Streamable HTTP transport (POST only, JSON responses, no
SSE required), OAuth 2.1 with dynamic client registration and PKCE S256, and
RFC 8707 `resource` support. The sequence is:

1. `POST /mcp` without a token → 401 with `WWW-Authenticate: Bearer
   resource_metadata="https://elixir.poapkings.com/.well-known/oauth-protected-resource",
   scope="<every standard capability>"`.
2. Read that document, then the authorization-server metadata it points to.
3. `POST /oauth/register` with your `redirect_uris` (https, or http on
   localhost / 127.0.0.1 / [::1]).
4. Send the user to `/oauth/authorize` with `client_id`, `redirect_uri`,
   `code_challenge` (S256), `scope=cr:read`,
   `resource=https://elixir.poapkings.com/mcp`, and `state`.
5. Exchange the code at `/oauth/token` with `code_verifier` and the same
   `resource`. Access tokens last an hour; refresh tokens rotate on every use.
6. Authenticate each request with `Authorization: Bearer <access_token>`.
   Call `server/discover` on MCP 2026-07-28 or `initialize` on the supported
   2025 revisions. Check the principal in `_meta`, then use `tools/list` on
   the same connection. [Protocol and required headers](/docs/protocol#connection-discovery).

The official MCP SDKs implement steps 1 to 5; `mcp-remote` bridges a
stdio-only client to this flow.
