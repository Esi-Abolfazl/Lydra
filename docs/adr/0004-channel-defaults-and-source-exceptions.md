# 0004. Channel defaults and source exceptions

- **Status:** accepted
- **Date:** 2026-12-21
- **Deciders:** owner

## Context

0.4.x routed by source patterns: a list of routes (first match wins) and a default route. The window could not show why one notification went to one channel, and a wildcard route could not be edited in the UI. The owner picked a channel-first design (direction B): each channel shows its own rule, and the Sources page holds the per-source switches. Job settings win over a source's declared name.

## Decision

- Each channel has `default` (`all`: every source, or `none`: only sources turned on) and `level` (`all`, `warn` or `error`). A notification with no level counts as info.
- `config.json` `sources` holds exceptions only: rule key, then channel, then `on` or `off`. Setting an exception equal to the channel's current default removes that key, and an empty source map is removed. A default change never rewrites the list: a stored exception equal to the new default is inactive, and `serves()` ignores it. So Every source, Only sources I turn on, Every source restores the same Off list. `GET /v1/sources` returns the active exceptions only.
- The rule key is `job.<name>` for a notice sent with a job run token, or lydrad's own failed-run notice. Otherwise it is the declared `source`. The entry keeps its declared source and stores the key as `rule`.
- Channels that serve a key: default `all` minus its `off`, plus its `on`. A channel whose level filter rejects the notice records `skipped:level`. `routed` records `default` or `on` per channel.
- The desktop fallback runs only when at least one channel was tried and every try failed. A level skip never triggers it, and the fallback ignores the level.
- Migration: `Config::load` reads `routes` and `defaultRoute` once. Default route members get default `all`, the others `none`. Each exact-source route becomes exceptions against those defaults. A wildcard route is logged and dropped, and so are the later exact routes it would have shadowed (first match won). The migrated file is saved. A failed save is logged and lydrad runs on the migrated config, and the two keys leave the struct.
- A sender may declare a `job.<name>` source only with that job's own token. Any other sender gets 400 `job-source-needs-job-token`, so nobody can claim a job's settings.
- Removing a job drops `sources["job.<name>"]`. Removing a channel drops its secret, its test result and every exception for it.
- Owner endpoints change one channel or one exception per write (`/v1/channels`, `/v1/sources`). The window sends `expect` with a channel: `new` never overwrites one, `there` never creates one. A lydrad older than this ignores it. `PUT /v1/config` writes only `remote` and `tz`.
- Amended 2026-12-22: **this Mac relays its other machines.** lydrad reads the history of each machine in `clients/hosts.json` every 15 s and sends new notifications through its own channels (`hub/src/relay.rs`). A machine's own channels still send too. The rule key is `<key>@<machine>`, which no sender can declare. The first contact sends nothing old. `relay.json` holds the last ID per certificate fingerprint and moves after each delivery, so a crash can repeat one notification but never skips one. The copy in the local history has `via`: a copy is never relayed again (no loops), and the window shows only the original. Removing a job or a machine keeps its `@<machine>` exceptions here; the Sources page resets them. Rejected: the machine pushes to this Mac, which needs an open port here and a token there, and loses notifications while this Mac sleeps.
- Wrong code: a second implementation of the rule key or of "which channels serve a key" outside `hub/src/routes.rs`. The window reads `rule` from the entry and `channels[].sends` from `GET /v1/sources`.

## Alternatives considered

- **Keep routes, add a UI for them** : wildcard and first match wins are hard to show, and a route repeats what a default says.
- **Per-source list of channels** : stores a full list per source, so a new channel never reaches sources that have a list.

## Consequences

**Positive:** one place decides delivery; the window shows the reason per channel; a new channel reaches every source by default.

**Negative / accepted trade-offs:** a wildcard route is lost on migration. Legacy routes on a job's declared source no longer apply to job-token notices, which use `job.<name>`. `config.json` can keep inactive exceptions after a default change. Old history entries have no `routed` or `rule`, so they show no reasons.

**Follow-ups:** none.
