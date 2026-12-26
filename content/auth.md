# auth.md

You are an agent. This page tells you how to get into someone's account at Invoice by Better-Accountant ({origin}), to work with their invoices. Not an agent? Read [the developer guide]({origin}/developers).

You register with the email address of the account's owner, they log in and type a code that you show them, and you get a token. There's no way in without them: `anonymous` and `identity_assertion` aren't supported here. Someone who has no account yet gets one when they log in with Google.

Follow the steps in order. If you're an MCP client that can open a browser and be sent back to, use plain OAuth instead: the address is `{origin}/api/mcp`, and `{origin}/.well-known/oauth-authorization-server` has the rest.

## Step 1: Discover

What you're after is `{origin}/api/mcp`, a [Model Context Protocol](https://modelcontextprotocol.io) server. These say the same as this page, for programs:

- `{origin}/.well-known/oauth-protected-resource`
- `{origin}/.well-known/oauth-authorization-server`, with the `agent_auth` block

The scopes are `read` and `write`. You don't ask for one: the owner chooses whether you may only read.

## Step 2: Register

Tell the user that you're about to ask for access to their invoices here, and ask which email address they log in with. Don't guess it. Then:

```http
POST {origin}/api/agent/identity
Content-Type: application/json

{ "type": "service_auth", "login_hint": "user@example.com" }
```

```json
{
  "registration_id": "reg_...",
  "registration_type": "service_auth",
  "claim_url": "{origin}/api/agent/identity/claim",
  "claim_token": "clm_...",
  "claim_token_expires": "2026-12-27T09:30:00Z",
  "post_claim_scopes": ["read", "write"],
  "claim": {
    "user_code": "123456",
    "expires_in": 600,
    "verification_uri": "{origin}/connect?claim=clv_...",
    "interval": 5
  }
}
```

Keep `claim_token` to yourself, and only until step 4 is done. It isn't shown again.

## Step 3: Show the link and the code

Give the user `verification_uri` and `user_code` in one message, such as:

> Open this link, log in, and type this code there: **123456**
> {origin}/connect?claim=clv_...

The code goes into that page, not back to you. They have to log in with the address you registered with, and have 10 minutes and 5 tries.

## Step 4: Wait for them

Ask every `interval` seconds:

```http
POST {origin}/api/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:workos:agent-auth:grant-type:claim&claim_token=clm_...
```

Until they're done you get a `400` with an `error`:

| `error` | What to do |
| --- | --- |
| `authorization_pending` | Ask again after `interval` seconds |
| `slow_down` | Wait 5 seconds longer each time |
| `rate_limited` (with a `429`) | Wait a minute, then ask every `interval` seconds |
| `expired_token` | Stop asking. The code is too old or was typed wrong too often, or the user refused. Ask them whether to try again |

To try again, get a new link and code with the same `claim_token`, and go back to step 3 with what's in `claim_attempt`. The old link stops working:

```http
POST {origin}/api/agent/identity/claim
Content-Type: application/json

{ "claim_token": "clm_...", "email": "user@example.com" }
```

Once they've let you in, step 4 answers with:

```json
{
  "access_token": "bat_...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "scope": "read write",
  "identity_assertion": "bas_...",
  "assertion_expires": "2027-01-25T09:30:00Z"
}
```

`scope` is what the user allowed: `read`, or `read write`. Store `identity_assertion` as you would a password. It's an opaque text here, so don't try to decode it.

## Step 5: Use it

```sh
curl {origin}/api/mcp \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

`tools/list` describes each tool. Call one with the method `tools/call` and `{"name": "find_invoices", "arguments": {}}` as `params`. The token works at this address only, not at the rest of the API.

## Step 6: Get a new access token

After an hour, or at a `401`, trade the assertion for a new one. The answer is as in step 4, with a later `assertion_expires`:

```http
POST {origin}/api/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=bas_...&resource={origin}/api/mcp
```

The same assertion works as often as you like, until nobody has used it for 30 days. `invalid_grant` means that it's too old or that the user disconnected you: throw it away, and ask them before you go back to step 2.

## When you're done

Send either token to `{origin}/api/oauth/revoke` as `token=...`, form-encoded. That ends the connection, so both stop working. The user can do the same under [Settings, Connected apps]({origin}/settings/apps).

## Errors when you register

These have an `error` for you and a `message` that explains it.

| `error` | Status | What to do |
| --- | --- | --- |
| `anonymous_not_enabled`, `issuer_not_enabled` | 400 | Register with `service_auth` |
| `invalid_login_hint` | 400 | Send the user's email address |
| `invalid_request` | 400 | Correct what you sent |
| `invalid_claim_token` | 401 | It's too old, or the user refused. Ask them before you go back to step 2 |
| `claimed_or_in_flight` | 409 | You're in already. Go to step 4 |
| `rate_limited` | 429 | Wait a minute |

At a `5xx`, wait a little longer each time and send the same again. Don't repeat anything else that failed without changing it.
