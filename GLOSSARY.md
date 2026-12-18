# Fuse Frenzy

A grid bomb-arena game, played solo against **Bots**, two on one keyboard (up to four players either way), or online in a **Room** of up to eight.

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

**Celebration**:
What the winner of a **Round** performs once it is over, after a short pause on the final **Elimination**, picked by its winner from four: Shush, Knee slide, Calm down and Robot dance. A **Round** that ends with no winner has no **Celebration**.
_Avoid_: emote, taunt, victory dance

**Elimination**:
A player leaving the **Round** because a **Flame** or a **Sudden death** wall caught their robot, which stays marked for a moment where it was caught. The last one left wins the **Round**.
_Avoid_: death, kill, fall, dying

**Idle robot**:
The robot of a player who disconnected during a **Round**: it stands still until the **Round** ends, can still be blown up, and never counts toward the last one standing, so it can't win.
_Avoid_: ghost, AFK player

**Seat**:
One of the player slots in a **Round**, held by the **Host**, a **Guest**, a local player, or a **Bot**. A **Round** has two to four **Seats** on one device, and up to eight in a **Room**, where humans always take a **Seat** before **Bots** do.
_Avoid_: slot, player number

**Bot**:
A **Seat** played by the computer. The number of **Bots** is chosen before play; online, a **Bot** gives up its **Seat** when a human needs it.
_Avoid_: AI, CPU, computer player

## Arena

**Board**:
The grid of walls, crates and floor that a **Round** is played on, in one of two sizes, Normal or Large, chosen before play.
_Avoid_: map, level, arena

**Bomb**:
What a player drops on their own tile; when its fuse runs out it goes off and spreads **Flames** in four directions, as far as its range reaches. A **Flame** that reaches another **Bomb** sets it off too.
_Avoid_: mine, dynamite

**Flame**:
A tile that burns briefly after a **Bomb** goes off: it eliminates any player on it, destroys crates, burns any **Power-up** already lying there, and sets off other **Bombs**.
_Avoid_: fire

**Power-up**:
An upgrade a destroyed crate may leave behind, which a player collects by walking onto it: one more **Bomb** at a time, longer **Flames**, faster movement, **Kick** or **Shove**, for the rest of the **Round**. When a robot is eliminated and the **Round** goes on, every **Power-up** it gained scatters onto free floor at random across the **Board**, for the others to collect.
_Avoid_: item, bonus, pickup

**Kick**:
A **Power-up** that lets a player send a **Bomb** sliding by walking into it; it slides until something blocks it, its fuse still burning.
_Avoid_: push, punch, throw

**Shove**:
A **Power-up** that lets a player knock another robot back one tile by walking into it, if that tile is free to walk on.
_Avoid_: push, bump

**Sudden death**:
The end phase of a long **Round**, when walls close in tile by tile from the edges until no one can survive.
_Avoid_: overtime, shrinking arena
