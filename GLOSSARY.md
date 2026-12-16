# Fuse Frenzy

A grid bomb-arena game for 1-4 players, played solo against bots, two on one keyboard, or online in a room.

## Online play

**Room**:
An online game session, owned by one **Host**, that **Guests** join by typing its **Room code**. It exists only while its **Host** is present.
_Avoid_: lobby, channel, server

**Room code**:
The short code a **Host** shares so **Guests** can find the **Room**.
_Avoid_: room id, invite, password

**Host**:
The player who creates a **Room** and runs the authoritative game for everyone in it; when the **Host** leaves, the **Room** ends.
_Avoid_: server, owner, admin

**Guest**:
A player who joins a **Room** by its **Room code**, sends their inputs to the **Host**, and sees the **Host**'s game.
_Avoid_: client, peer, joiner

**Spectator**:
A **Guest** without a **Seat** in the current **Round**, who watches it and takes a free **Seat** at the next one.
_Avoid_: watcher, observer

## Rounds

**Round**:
One match on a fresh board, from the start until one player (or nobody) is left.
_Avoid_: game, match

**Idle robot**:
The robot of a player who disconnected during a **Round**: it stands still until the **Round** ends, can still be blown up, and never counts toward the last one standing, so it can't win.
_Avoid_: ghost, AFK player

**Seat**:
One of the four player slots in a **Round**, held by the **Host**, a **Guest**, a local player, or a bot.
_Avoid_: slot, player number

## Arena

**Bomb**:
What a player drops on their own tile; when its fuse runs out it goes off and spreads **Flames** in four directions, as far as its range reaches. A **Flame** that reaches another **Bomb** sets it off too.
_Avoid_: mine, dynamite

**Flame**:
A tile that burns briefly after a **Bomb** goes off: it eliminates any player on it, destroys crates, burns any **Power-up** already lying there, and sets off other **Bombs**.
_Avoid_: fire

**Power-up**:
An upgrade a destroyed crate may leave behind, which a player collects by walking onto it: one more **Bomb** at a time, longer **Flames**, or faster movement, for the rest of the **Round**.
_Avoid_: item, bonus, pickup

**Sudden death**:
The end phase of a long **Round**, when walls close in tile by tile from the edges until no one can survive.
_Avoid_: overtime, shrinking arena
