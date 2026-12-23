# Facteur for Claude Code

This plugin lets Claude Code read the emails and SMS your application sends during a test. Ask for example: "Sign up on staging and give me the code received by email."

It holds two things: the connection to the Facteur MCP server, and a skill that says how to wait for a message and check it.

## Install

```sh
claude plugin marketplace add https://github.com/Aliud-Corp/facteur-sdk
claude plugin install facteur@facteur
```

Claude Code asks for an API key. Make one in Facteur, under **Settings > Agents (MCP)**. Read only is enough to find messages and read codes. Creating an inbox or checking the links of an email needs a key that can write.

## What leaves Facteur

Claude Code sends what it reads to the model that runs it. Do not connect a workspace that receives real messages from your customers.

## Another tool

Codex, Cursor, VS Code and any other MCP client connect to the same server without this plugin. The application writes the configuration for you, on the same page.

## Licence

MIT.
