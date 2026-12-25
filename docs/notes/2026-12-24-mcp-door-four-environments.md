# 2026-12-24 — The MCP door may run four environments

`elixir-mcp-mcp-web` had a ceiling of two environments, like the other
doors. A person's AI client sends several tool calls at once, and on
2026-12-24 that filled both: Lambda answered 429 to eight calls at 13:51Z
and two at 14:15Z (`EndpointActiveEnvironmentThrottles`, with
`EndpointActiveEnvironments` at 2 in both minutes, and no request-rate
throttle). At the ceiling Lambda refuses at once and does not queue, and no
retry showed in the log. The caller is the person's client, so a retry is
not ours to add.

`McpWebEndpoint` `MaxEnvironments` goes from 2 to 4 (Jamie, 2026-12-24:
"Approved: raise the Elixir MCP door's ceiling from 2 to 4 instances").
The web-api and the collector stay at two.

- **Cost:** environments run only while there is work. In the 14 days
  before, the door reached two in 80 minutes, so the extra ones should cost
  well under a dollar a month (an estimate). The ceiling still bounds what
  abuse could cost.
- **Database:** each environment holds at most four connections, so the
  doors' combined maximum goes from 20 to 28. `elixir-mcp-enc` peaked at 12
  in those 14 days.

`infra-controls.test.mjs` pins each door's ceiling.
