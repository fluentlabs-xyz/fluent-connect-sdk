# Set up Fluent Connect with your coding agent

This page is for a developer and for the coding agent they paste it into. It works before you sign
in to anything, and it is plain Markdown that needs no JavaScript to read.

**What you get.** Your agent adds Fluent ID login to an idea or to your React app on Fluent Testnet
(chain `20994`), on the dev environment only. If you also supply a verified testnet contract, it
saves the sponsorship rules and limits you approve, so the App pays the gas of the actions you
choose. Your agent does the work; Fluent hosts no agent or model. Nothing is funded, signed or
spent for you.

**What you do.** Describe your goal, sign in with Google when your client asks, read one plan, and
answer it with an explicit OK or with changes. Later you sign in once more in your own App's page,
as a person using your App would.

## 1. Copy this prompt into your coding agent

```text
Set up Fluent Connect for me on Fluent Testnet (chain 20994, dev only).
Read https://raw.githubusercontent.com/fluentlabs-xyz/fluent-connect-sdk/main/docs/agent-onboarding.md
and follow the skill it links to, step by step. Show me one plan and wait for my explicit OK
before you change any file or any Fluent setting.

My goal: <describe your idea, or say which project folder to use and what to add>
```

Replace the last line with your goal, for example "I want people to sign in to my chess site" or
"Add login to the app in this folder, and sponsor starting games and moves but not tournaments".

## 2. Install the Fluent package, or connect the dev Connect MCP

The agent configures your Organization and App through one remote MCP server:

```text
https://dashboard.fluent-connect.dev.gblend.xyz/mcp
```

It uses Streamable HTTP and signs you in with OAuth under your own Google account and your own
Dashboard rights. No token or password goes through the chat.

In Claude Code, Codex and Pi, install the Fluent package from this repository. It brings the
skill and this server, named `fluent-connect-dev`, in one step:

| Client | Install the package | Sign in | Then |
| --- | --- | --- | --- |
| Claude Code | `claude plugin marketplace add fluentlabs-xyz/fluent-connect-sdk`, then `claude plugin install fluent-connect@fluentlabs` | Run `/mcp` in the session, pick `fluent-connect-dev`, authenticate | Restart if its tools do not appear; resume with `claude --continue` |
| Codex | `codex plugin marketplace add fluentlabs-xyz/fluent-connect-sdk`, then `codex plugin add fluent-connect@fluentlabs` | `codex mcp login fluent-connect-dev` | Restart Codex; resume with `codex resume --last` |
| Pi | `pi install git:github.com/fluentlabs-xyz/fluent-connect-sdk` | Run `/mcp login fluent-connect-dev` in the session | Run `/reload` in the session |

A server you already added as this guide says stays the one connection: Claude Code skips the
package's server when one with the same URL is configured, and Codex and Pi keep a configured
server named `fluent-connect-dev` in place of the package's. Codex and Pi keep a server you added
under another name beside the package's, so `codex mcp list` or `/mcp` in Pi then shows the URL
twice until you run the one command your agent gives you to remove your older entry. Installing
the package again changes nothing.

Without the package, add the server by hand. Before adding it, check that your client does not
already list a server with this URL, so you do not create a second entry:

| Client | Add the server | Sign in | Then |
| --- | --- | --- | --- |
| Claude Code | `claude mcp add --transport http fluent-connect-dev https://dashboard.fluent-connect.dev.gblend.xyz/mcp` | Run `/mcp` in the session, pick `fluent-connect-dev`, authenticate | Restart if its tools do not appear; resume with `claude --continue` |
| Codex | `codex mcp add fluent-connect-dev --url https://dashboard.fluent-connect.dev.gblend.xyz/mcp` | `codex mcp login fluent-connect-dev` | Restart Codex; resume with `codex resume --last` |
| Pi | `pi mcp add fluent-connect-dev --url https://dashboard.fluent-connect.dev.gblend.xyz/mcp` | `pi mcp login fluent-connect-dev` | Run `/reload` in the session |
| claude.ai chat | Settings, Connectors, add a custom connector with the URL above | The connector's Connect button | Start a new chat, or continue in the same one |
| Any other MCP client | A remote Streamable HTTP server with OAuth at the URL above | The client's own OAuth flow | Its own restart, if it needs one |

`claude mcp list`, `codex mcp list` and `/mcp` in a Pi session show what is already configured.

**Permissions.** The server asks for scopes at sign-in:

- `mcp:read` lets the agent see your Organizations and Apps and prepare a plan.
- `mcp:write` lets it create an Organization or App and register your origin and callback.
- `mcp:funds` is needed only for sponsorship rules and limits. A login-only setup does not use it.

No tool of this server deposits funds or signs a transaction, and the skill keeps the agent away
from roles, Session Policies and the App's Admin-only `session_keys` switch.

**Restart and resume.** Adding a server or signing in can need a client restart. After it, say
"continue the Fluent Connect setup" in the same project folder. The agent reads the current state
again before it does anything, so nothing is created twice.

**Chat without local files.** In claude.ai chat the agent can plan from a description or a pasted
ABI and configure your App, but it cannot edit your project. It ends with the exact changes for
you, or for a coding agent with access to the folder, to apply.

**Large repositories.** In Claude Code the package also ships `scout`, an optional read-only
subagent on a smaller model that searches a large repository when your agent hands it one search.
Nothing starts it automatically, and it decides and writes nothing; your agent keeps the plan and
every change.

## 3. What the agent follows

The agent follows one skill, the same one the Fluent packages for Claude Code, Codex and Pi
install:

- [`skills/fluent-connect-sdk/SKILL.md`](../skills/fluent-connect-sdk/SKILL.md)
  (raw: `https://raw.githubusercontent.com/fluentlabs-xyz/fluent-connect-sdk/main/skills/fluent-connect-sdk/SKILL.md`)
- [The Wallet login reference](../skills/fluent-connect-sdk/references/wallet-login.md)
  (raw: `https://raw.githubusercontent.com/fluentlabs-xyz/fluent-connect-sdk/main/skills/fluent-connect-sdk/references/wallet-login.md`)
- [The sponsorship reference](../skills/fluent-connect-sdk/references/sponsorship.md)
  (raw: `https://raw.githubusercontent.com/fluentlabs-xyz/fluent-connect-sdk/main/skills/fluent-connect-sdk/references/sponsorship.md`)

In short, the agent:

1. Answers general Fluent questions from read-only Fluent context and asks for project access
   only when your goal needs it.
2. Reads your project and your Fluent state, and asks only for what it cannot find: for
   sponsorship, who is eligible and the limits, which it never guesses.
3. Shows one plan: the Organization and App, the files it will change, the origin and callback it
   will register, and for sponsorship the contract, the included and excluded methods, the
   eligible users, every limit with its unit and period, and the current funding.
4. Waits for your explicit OK. Declining, or changing the plan, changes nothing.
5. Applies the plan, reads every setting back and runs your App on a local link.
6. Tells you what it verified and what it did not. A login it could not watch in a browser is
   reported as unverified until you confirm it.

## Existing Direct login integrations

An App that already logs in with Direct login, through its own `privyClientId`, keeps working as
it is. The agent does not move it to Wallet login unless your approved plan says so. Its guides
ship with the package, in `node_modules/@fluent.xyz/connect/docs/`, starting at
[getting-started.md](../packages/connect/docs/getting-started.md).
