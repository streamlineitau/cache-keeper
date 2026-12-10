<img width="1280" height="640" alt="README banner · 1280×640@1x" src="https://github.com/user-attachments/assets/cd872d86-a20b-4773-a217-b21a437f1979" />


# Cache-Keeper

A mod for Claude Code that shows whether a chat's prompt cache is still warm, how long it has left, and what it would cost to rewrite once it goes cold.

- **See the cache at a glance.** A bar above the chat box reads `Cache status: Active - 52:42 left | ctx 359k | rewrite = $2.87 | session $12.40`. Active is green, Inactive is red.
- **A countdown under the chat box.** The status line reads `Status: 🟢 Active - 52:42 left`, then `Status: 🔴 Inactive` once the window closes.
- **Keep big chats warm.** A dropdown on the bar (Auto, On, Off) sends a small ping just before the cache expires, for as long as that is cheaper than a rewrite. Once it would cost more, it stops and saves a handoff.
- **Asks before an expensive cold send.** When the cache is cold and your next message would cost $1 or more to rewrite, a card asks: Send, Hand off instead, or Cancel.
- **Hand a chat off.** `/cache-handoff` writes a brief a fresh chat can carry on from, and saves it to a file.

It is off in every chat until you turn it on with `/cache-keeper-on`.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install cache-keeper --marketplace streamlineitau/cache-keeper
```

Answer `y` to add the marketplace, then pick a scope (user is the first one).

From a shell:

```
claude plugin install cache-keeper --marketplace streamlineitau/cache-keeper
```

In the Claude desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `streamlineitau/cache-keeper`, then Add plugin.

## Use

Turn it on in a chat with `/cache-keeper-on`. Then:

| Command | What it does |
| --- | --- |
| `/cache-keeper-on` | Turns Cache-Keeper on in this chat: the bar, the countdown, keep-warm and the cold-send card |
| `/cache-keeper-off` | Turns it off in this chat |
| `/cache` | The full status: time left, the rewrite cost, keep-warm, the last ping and the last handoff |
| `/cache-warm auto` | Keeps the chat warm only when a rewrite would cost $0.50 or more (the default) |
| `/cache-warm on` | Keeps the chat warm whatever its size |
| `/cache-warm off` | Never pings |
| `/cache-handoff` | Writes a handoff brief and saves it |
| `/cache-guard-preview` | Shows the cold-send card with this chat's numbers. Sends nothing |

You can also ask Claude to "hand this chat off". The included `session-handoff` skill writes the brief and saves it with the mod.

On the bar:

- **ctx**: the tokens a cold send writes to the cache again.
- **rewrite**: what that costs.
- **session**: what the chat has cost so far.

## Good to know

- Costs are estimates at Anthropic's API list prices. On a subscription they show how much of your allowance a rewrite uses, not money you pay. Models with no known price show tokens only and are never pinged.
- Keep-warm pings are real model calls in your chat, billed like any other. Each one reads the cache, so it costs a small fraction of a rewrite. Keep-warm stops once more pings and a handoff would cost more than one rewrite.
- Handoffs are saved to `~/.claude/cache-keeper/handoffs/`. Anything that looks like a key or password is taken out first.
- The status line under the chat box is plain text, so it uses coloured circles. The bar above the chat box draws the words in colour.
- If nobody answers the cold-send card for three minutes, or it can't be shown, your message is sent anyway.
- Cache-Keeper sends nothing anywhere except its own model calls in your chat.

## Develop

```
claude plugin validate .
claude plugin test .
```

## Credits

The `session-handoff` skill is adapted from [softaworks/agent-toolkit](https://github.com/softaworks/agent-toolkit) (MIT). See [CREDITS.md](skills/session-handoff/CREDITS.md).

## Author

Feras Sleiman<br>
Streamline Information Technology Pty Ltd

## Licence

[MIT](LICENSE)
