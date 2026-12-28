# Slack reserved threads

> **Scope:** daemon, Slack only.
>
> Related documents: [session-concept.md](session-concept.md),
> [slack-code-channels.md](slack-code-channels.md)

## 1. Why

A session is keyed on its thread, and Slack names a thread by the `ts` of its root message. So a
session could not start before something was posted. A reserved thread lets a run start first and
post its root message later, when it has something to say.

## 2. How a thread is reserved

`SlackConnection.reserveThread(channel)` returns a **stand-in**: an id shaped like a Slack `ts`,
because transcripts order by it. The session keeps the stand-in for its whole life.

- A code channel returns `undefined`, because the channel is already one thread. The caller posts as
  usual.
- A public channel the bot is not in is joined at once. A refusal later would lose the run's answer.

## 3. How the stand-in is translated

`ReservedThreads` (`packages/daemon/src/slack/reserved-threads.ts`) wraps the connection's Web API
client, so no caller has to know that a thread is reserved.

| Direction                              | Before the root post                                        | After it                         |
| -------------------------------------- | ----------------------------------------------------------- | -------------------------------- |
| `chat.postMessage` to the stand-in     | Posted to the channel; its `ts` becomes the root            | Sent to the root's thread        |
| Any other call that names the stand-in | Not sent: there is nothing to act on                        | Sent with the root's `ts`        |
| A message Slack delivers in the thread | None can arrive                                             | Routed to the stand-in's session |
| A link to the thread                   | `undefined`, so approval DMs and the Work page leave it out | The root's permalink             |

`awaitsRoot(channel, thread)` tells a caller whether the root is still missing.

## 4. Across a restart

The local store keeps each reservation, and then its root, in `slack_reserved_thread`, per workspace
and bot. A connection loads them when it opens, so a reply still finds its session, and a run that
had not posted yet still opens its thread. A failed save is logged and costs only that link after a
restart. Retention keeps a row for as long as its session exists.

## 5. What opens a run's thread

A schedule or webhook fire marked `replyAsPost` reserves its thread instead of posting an anchor. The
first thing the run has to show becomes the root:

| Run                            | Root post                                                      |
| ------------------------------ | -------------------------------------------------------------- |
| Answers                        | The answer                                                     |
| Needs a person first           | The approval card, with the answer under it                    |
| Fails                          | The error                                                      |
| Has nothing to say             | The first line of its usual anchor, then `: nothing to report` |
| Is cancelled before it answers | None                                                           |

Where a thread cannot be reserved, the fire posts its anchor as usual.

An answer over 5,000 characters is posted as a short summary, with the whole answer in the thread. A
separate read-only model call on the agent's runtime writes the summary. If it fails, runs past a
minute or is too long, the answer's title and opening paragraph are posted instead. An answer under
an approval card gets no summary.
