# Lydra: design context

Who Lydra is for, what it is for and where it draws the line. Capabilities are in `README.md`, terms in `CONTEXT.md`, the interface platform and brand in `PRODUCT.md`.

## Users

- **Primary:** one technical owner of several Claude accounts, on a Mac, who also runs scripts, agents and a home server.
- **Situation:** many glances a day, a few seconds each, between Claude windows. Now and then a longer visit to approve a job, find out why a run failed or set up a channel.
- **Assumed, not confirmed:** other people who install a release want the accounts part first and may never use the hub.

## Jobs, most frequent first

1. Which account do I use now, and open it.
2. Did anything fail, and does anything wait for me.
3. Decide on what an agent asks: approve a job or a change, with the exact command in view.
4. Find out why: the run, its output, the channel, the machine.
5. Set up: accounts, groups, machines, channels, agent apps.

## What "needs me" means

Something only the owner can decide or fix. A state that solves itself (a sleeping machine, a limit that resets) is shown where it belongs and is never counted.

## Stance

- The owner decides. An agent can ask, never act. What an agent claims about itself is marked as a claim.
- Nothing asks for attention without a reason and an action.
- Say what will happen before it happens, most of all when something is stopped, removed or run.
- No tokens, ever (`CLAUDE.md`, "No tokens, ever").
