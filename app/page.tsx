"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import RoomMap from "./room-map";

type GameStatus = "waiting" | "discussion" | "voting" | "round_result" | "ended";
type Suit = "♠" | "♥" | "♦" | "♣";

type Room = {
  room_code: string;
  status: GameStatus;
  round_number: number;
  jack_player_id: string | null;
  winner_side: "players" | "citizens" | null;
  countdown_ends_at: string | null;
};

type Player = {
  id: string;
  room_code: string;
  name: string;
  is_host: boolean;
  current_suit: Suit | null;
  guessed_suit: Suit | null;
  is_alive: boolean;
  position_x: number;
  position_y: number;
  joined_at: string;
};

type ChatMessage = {
  id: number;
  room_code: string;
  sender_name: string;
  message: string;
  created_at: string;
};

const SUITS: Suit[] = ["♠", "♥", "♦", "♣"];
const SUIT_NAMES = ["Spades", "Hearts", "Diamonds", "Clubs"];
const PLAYER_SPAWNS = [
  { position_x: 500, position_y: 330 },
  { position_x: 460, position_y: 500 },
  { position_x: 380, position_y: 640 },
  { position_x: 540, position_y: 640 },
];

function randomSuit(): Suit {
  return SUITS[Math.floor(Math.random() * SUITS.length)];
}

function getPlayerSpawn(index: number) {
  if (index < PLAYER_SPAWNS.length) return PLAYER_SPAWNS[index];
  const extraIndex = index - PLAYER_SPAWNS.length;
  const angle = extraIndex * 2.4;
  const radius = 35 + (extraIndex % 6) * 18;
  return {
    position_x: 500 + Math.cos(angle) * radius,
    position_y: 470 + Math.sin(angle) * radius,
  };
}

function getPlayerId(): string {
  const storedId = window.localStorage.getItem("joh_player_id");
  if (storedId) return storedId;
  const id = `p_${Math.random().toString(36).slice(2, 11)}`;
  window.localStorage.setItem("joh_player_id", id);
  return id;
}

export default function Home() {
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [playerName, setPlayerName] = useState("");
  const [roomCodeInput, setRoomCodeInput] = useState("");
  const [currentRoom, setCurrentRoom] = useState<string | null>(null);
  const [roomData, setRoomData] = useState<Room | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [countdownDuration, setCountdownDuration] = useState("20");
  const [customCountdownSeconds, setCustomCountdownSeconds] = useState("60");
  const [guessingDuration, setGuessingDuration] = useState("60");
  const [customGuessingSeconds, setCustomGuessingSeconds] = useState("120");
  const [countdownSeconds, setCountdownSeconds] = useState<number | null>(null);
  const [localPlayerInCell, setLocalPlayerInCell] = useState(false);
  const pendingPositionRef = useRef<{ x: number; y: number } | null>(null);
  const positionWriteInFlightRef = useRef(false);
  const me = players.find((player) => player.id === playerId);

  useEffect(() => {
    setPlayerId(getPlayerId());
  }, []);

  useEffect(() => {
    const endsAt = roomData?.countdown_ends_at;
    if (!endsAt) {
      setCountdownSeconds(null);
      return;
    }

    const updateCountdown = () => {
      setCountdownSeconds(Math.max(0, Math.ceil((Date.parse(endsAt) - Date.now()) / 1000)));
    };
    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(interval);
  }, [roomData?.countdown_ends_at]);

  const refreshState = useCallback(async () => {
    if (!supabase || !currentRoom) return;
    const [roomResult, playersResult] = await Promise.all([
      supabase.from("joh_rooms").select("*").eq("room_code", currentRoom).single(),
      supabase.from("joh_players").select("*").eq("room_code", currentRoom).order("joined_at"),
    ]);
    if (roomResult.error) {
      setNotice(`Could not load room: ${roomResult.error.message}`);
      return;
    }
    if (playersResult.error) {
      setNotice(`Could not load players: ${playersResult.error.message}`);
      return;
    }
    setRoomData(roomResult.data as Room);
    setPlayers((playersResult.data ?? []) as Player[]);
  }, [currentRoom]);

  useEffect(() => {
    const client = supabase;
    if (!client || !currentRoom) return;
    let active = true;
    let channel: RealtimeChannel;

    const loadRoom = async () => {
      const [roomResult, playersResult, messagesResult] = await Promise.all([
        client.from("joh_rooms").select("*").eq("room_code", currentRoom).single(),
        client.from("joh_players").select("*").eq("room_code", currentRoom).order("joined_at"),
        client.from("joh_messages").select("*").eq("room_code", currentRoom).order("created_at"),
      ]);
      if (!active) return;
      if (roomResult.error || playersResult.error || messagesResult.error) {
        setNotice(
          `Could not load room data: ${
            roomResult.error?.message ??
            playersResult.error?.message ??
            messagesResult.error?.message
          }`,
        );
        return;
      }
      setRoomData(roomResult.data as Room);
      setPlayers((playersResult.data ?? []) as Player[]);
      setMessages((messagesResult.data ?? []) as ChatMessage[]);
    };

    channel = client
      .channel(`room-${currentRoom}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "joh_rooms", filter: `room_code=eq.${currentRoom}` },
        () => void refreshState(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "joh_players", filter: `room_code=eq.${currentRoom}` },
        (payload) => {
          if (payload.eventType === "DELETE") {
            const deletedId = (payload.old as { id?: string }).id;
            if (deletedId) setPlayers((current) => current.filter((player) => player.id !== deletedId));
            return;
          }

          const updatedPlayer = payload.new as Player;
          setPlayers((current) => {
            const existing = current.some((player) => player.id === updatedPlayer.id);
            const nextPlayers = existing
              ? current.map((player) => (player.id === updatedPlayer.id ? updatedPlayer : player))
              : [...current, updatedPlayer];
            return nextPlayers.sort((left, right) => left.joined_at.localeCompare(right.joined_at));
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "joh_messages", filter: `room_code=eq.${currentRoom}` },
        (payload) => {
          const message = payload.new as ChatMessage;
          setMessages((current) =>
            current.some((existing) => existing.id === message.id)
              ? current
              : [...current, message],
          );
        },
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setNotice("Live updates could not connect. Check Supabase Realtime settings.");
        }
      });

    void loadRoom();
    return () => {
      active = false;
      void client.removeChannel(channel);
    };
  }, [currentRoom, refreshState]);

  const runAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const enterRoom = (code: string) => {
    setCurrentRoom(code);
  };

  const syncPlayerPosition = useCallback((position: { x: number; y: number }) => {
    const client = supabase;
    const roomCode = currentRoom;
    const currentPlayerId = playerId;
    if (!client || !roomCode || !currentPlayerId) return;
    pendingPositionRef.current = position;
    if (positionWriteInFlightRef.current) return;
    positionWriteInFlightRef.current = true;

    const flushPositions = async () => {
      try {
        while (pendingPositionRef.current) {
          const nextPosition = pendingPositionRef.current;
          pendingPositionRef.current = null;
          const { error } = await client
            .from("joh_players")
            .update({ position_x: nextPosition.x, position_y: nextPosition.y })
            .eq("room_code", roomCode)
            .eq("id", currentPlayerId);
          if (error) {
            setNotice(`Could not sync player movement: ${error.message}`);
            pendingPositionRef.current = null;
          }
        }
      } catch (error) {
        setNotice(
          `Could not sync player movement: ${
            error instanceof Error ? error.message : "Unknown error."
          }`,
        );
        pendingPositionRef.current = null;
      } finally {
        positionWriteInFlightRef.current = false;
      }
    };

    void flushPositions();
  }, [currentRoom, playerId]);

  const createRoom = () =>
    runAction(async () => {
      if (!supabase || !playerId) throw new Error("Supabase is not configured yet.");
      const name = playerName.trim();
      if (!name) throw new Error("Enter your player name first.");
      const code = Math.random().toString(36).slice(2, 6).toUpperCase();
      const { error: roomError } = await supabase.from("joh_rooms").insert({ room_code: code });
      if (roomError) throw new Error(`Could not create room: ${roomError.message}`);
      const spawn = getPlayerSpawn(0);
      const { error: playerError } = await supabase.from("joh_players").upsert({
        id: playerId,
        room_code: code,
        name,
        is_host: true,
        ...spawn,
      });
      if (playerError) throw new Error(`Could not add host: ${playerError.message}`);
      enterRoom(code);
    });

  const joinRoom = () =>
    runAction(async () => {
      if (!supabase || !playerId) throw new Error("Supabase is not configured yet.");
      const name = playerName.trim();
      const code = roomCodeInput.trim().toUpperCase();
      if (!name || !code) throw new Error("Enter your name and a room code.");
      const { data: room, error } = await supabase
        .from("joh_rooms")
        .select("*")
        .eq("room_code", code)
        .maybeSingle();
      if (error) throw new Error(`Could not find room: ${error.message}`);
      if (!room) throw new Error("Room not found. Check the code and try again.");
      if (room.status !== "waiting") throw new Error("This game has already started.");
      const { data: currentPlayers, error: playersError } = await supabase
        .from("joh_players")
        .select("id")
        .eq("room_code", code);
      if (playersError) throw new Error(`Could not load room players: ${playersError.message}`);
      const spawn = getPlayerSpawn(currentPlayers?.length ?? 0);
      const { error: playerError } = await supabase.from("joh_players").upsert({
        id: playerId,
        room_code: code,
        name,
        is_host: false,
        ...spawn,
      });
      if (playerError) throw new Error(`Could not join room: ${playerError.message}`);
      enterRoom(code);
    });

  const beginCountdown = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData) {
        throw new Error("Could not start the countdown. Reload the room and try again.");
      }
      if (!me?.is_host) throw new Error("Only the host can start the countdown.");
      if (roomData.status !== "waiting") throw new Error("This game has already started.");
      if (players.length < 3) throw new Error("At least 3 players are required to start.");

      const duration =
        countdownDuration === "custom"
          ? Number(customCountdownSeconds)
          : Number(countdownDuration);
      if (!Number.isInteger(duration) || duration < 1 || duration > 3600) {
        throw new Error("Enter a custom countdown between 1 and 3600 seconds.");
      }

      const endsAt = new Date(Date.now() + duration * 1000).toISOString();
      const { data, error } = await supabase
        .from("joh_rooms")
        .update({ countdown_ends_at: endsAt })
        .eq("room_code", currentRoom)
        .eq("status", "waiting")
        .is("countdown_ends_at", null)
        .select("room_code")
        .maybeSingle();
      if (error) {
        const message = error.message.toLowerCase();
        if (message.includes("countdown_ends_at") && message.includes("schema cache")) {
          throw new Error(
            "Supabase is missing the countdown column. In Supabase SQL Editor, run: " +
              "ALTER TABLE public.joh_rooms ADD COLUMN IF NOT EXISTS countdown_ends_at timestamptz; " +
              "NOTIFY pgrst, 'reload schema';",
          );
        }
        throw new Error(`Could not start the countdown: ${error.message}`);
      }
      if (!data) throw new Error("A countdown is already running or the game has started.");
    });

  const cancelCountdown = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData?.countdown_ends_at) {
        throw new Error("There is no countdown to cancel.");
      }
      const { data, error } = await supabase
        .from("joh_rooms")
        .update({ countdown_ends_at: null })
        .eq("room_code", currentRoom)
        .eq("status", "waiting")
        .eq("countdown_ends_at", roomData.countdown_ends_at)
        .select("room_code")
        .maybeSingle();
      if (error) throw new Error(`Could not cancel the countdown: ${error.message}`);
      if (!data) throw new Error("The countdown has already finished or been cancelled.");
    });

  const beginGuessingCountdown = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData) {
        throw new Error("Could not start guessing. Reload the room and try again.");
      }
      if (!me?.is_host) throw new Error("Only the host can start guessing.");
      if (roomData.status !== "discussion") throw new Error("Discussion has already ended.");

      const duration =
        guessingDuration === "custom"
          ? Number(customGuessingSeconds)
          : Number(guessingDuration);
      if (!Number.isInteger(duration) || duration < 1 || duration > 3600) {
        throw new Error("Enter a custom guessing countdown between 1 and 3600 seconds.");
      }

      const endsAt = new Date(Date.now() + duration * 1000).toISOString();
      const { data, error } = await supabase
        .from("joh_rooms")
        .update({ status: "voting", countdown_ends_at: endsAt })
        .eq("room_code", currentRoom)
        .eq("status", "discussion")
        .is("countdown_ends_at", null)
        .select("room_code")
        .maybeSingle();
      if (error) throw new Error(`Could not start guessing countdown: ${error.message}`);
      if (!data) throw new Error("Guessing has already started or the room phase has changed.");
    });

  const startGame = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !me?.is_host) {
        throw new Error("Only the host can start the game.");
      }

      const [roomResult, playersResult] = await Promise.all([
        supabase.from("joh_rooms").select("*").eq("room_code", currentRoom).single(),
        supabase.from("joh_players").select("*").eq("room_code", currentRoom).order("joined_at"),
      ]);
      if (roomResult.error) throw new Error(`Could not check the countdown: ${roomResult.error.message}`);
      if (playersResult.error) throw new Error(`Could not load players: ${playersResult.error.message}`);

      const latestRoom = roomResult.data as Room;
      const latestPlayers = (playersResult.data ?? []) as Player[];
      if (
        latestRoom.status !== "waiting" ||
        !latestRoom.countdown_ends_at ||
        Date.parse(latestRoom.countdown_ends_at) > Date.now()
      ) {
        throw new Error("The game can start only after the countdown finishes.");
      }
      if (latestPlayers.length < 3) {
        throw new Error("At least 3 players are required to start.");
      }
      const jack = latestPlayers[Math.floor(Math.random() * latestPlayers.length)];
      for (const player of latestPlayers) {
        const { error } = await supabase
          .from("joh_players")
          .update({ current_suit: randomSuit(), guessed_suit: null, is_alive: true })
          .eq("id", player.id);
        if (error) throw new Error(`Could not set player suits: ${error.message}`);
      }
      const { error } = await supabase
        .from("joh_rooms")
        .update({
          status: "discussion",
          round_number: 1,
          jack_player_id: jack.id,
          countdown_ends_at: null,
        })
        .eq("room_code", currentRoom);
      if (error) throw new Error(`Could not start game: ${error.message}`);
    });

  const submitGuess = (suit: Suit) =>
    runAction(async () => {
      if (!supabase || !playerId) return;
      if (!localPlayerInCell) throw new Error("Enter your assigned cell before locking your suit.");
      const { error } = await supabase
        .from("joh_players")
        .update({ guessed_suit: suit })
        .eq("id", playerId);
      if (error) throw new Error(`Could not lock your guess: ${error.message}`);
    });

  const resolveRound = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData) return;
      let aliveCount = 0;
      let jackAlive = false;
      for (const player of players) {
        if (!player.is_alive) continue;
        const survived = player.guessed_suit === player.current_suit;
        const { error } = await supabase
          .from("joh_players")
          .update({ is_alive: survived })
          .eq("id", player.id);
        if (error) throw new Error(`Could not resolve player: ${error.message}`);
        if (survived) {
          aliveCount += 1;
          if (player.id === roomData.jack_player_id) jackAlive = true;
        }
      }
      const update =
        !jackAlive
          ? { status: "ended" as const, winner_side: "players" as const, countdown_ends_at: null }
          : aliveCount <= 2
            ? { status: "ended" as const, winner_side: "citizens" as const, countdown_ends_at: null }
            : { status: "round_result" as const, countdown_ends_at: null };
      const { error } = await supabase.from("joh_rooms").update(update).eq("room_code", currentRoom);
      if (error) throw new Error(`Could not finish the round: ${error.message}`);
    });

  const nextRound = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData) return;
      for (const player of players) {
        if (!player.is_alive) continue;
        const { error } = await supabase
          .from("joh_players")
          .update({ current_suit: randomSuit(), guessed_suit: null })
          .eq("id", player.id);
        if (error) throw new Error(`Could not prepare next round: ${error.message}`);
      }
      const { error } = await supabase
        .from("joh_rooms")
        .update({ status: "discussion", round_number: roomData.round_number + 1 })
        .eq("room_code", currentRoom);
      if (error) throw new Error(`Could not start next round: ${error.message}`);
    });

  const startNewGame = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !me?.is_host) {
        throw new Error("Only the host can start a new game.");
      }
      const { error: playersError } = await supabase
        .from("joh_players")
        .update({ current_suit: null, guessed_suit: null, is_alive: true })
        .eq("room_code", currentRoom);
      if (playersError) throw new Error(`Could not reset players: ${playersError.message}`);
      const { error: roomError } = await supabase
        .from("joh_rooms")
        .update({
          status: "waiting",
          round_number: 1,
          jack_player_id: null,
          winner_side: null,
          countdown_ends_at: null,
        })
        .eq("room_code", currentRoom);
      if (roomError) throw new Error(`Could not start a new game: ${roomError.message}`);
    });

  const endGame = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !roomData || !me?.is_host) {
        throw new Error("Only the host can end the game.");
      }
      if (!["waiting", "discussion", "voting", "round_result"].includes(roomData.status)) {
        throw new Error("The game cannot be ended from its current phase.");
      }

      const { data, error } = await supabase
        .from("joh_rooms")
        .update({ status: "ended", winner_side: null, countdown_ends_at: null })
        .eq("room_code", currentRoom)
        .eq("status", roomData.status)
        .select("room_code")
        .maybeSingle();
      if (error) throw new Error(`Could not end the game: ${error.message}`);
      if (!data) throw new Error("The game phase has changed. Refresh and try again.");
      setRoomData((current) =>
        current ? { ...current, status: "ended", winner_side: null, countdown_ends_at: null } : current,
      );
    });

  const leaveRoom = () =>
    runAction(async () => {
      if (!supabase || !currentRoom || !playerId) {
        throw new Error("Could not leave the room. Reload and try again.");
      }

      const { error } = await supabase
        .from("joh_players")
        .delete()
        .eq("room_code", currentRoom)
        .eq("id", playerId);
      if (error) throw new Error(`Could not leave the room: ${error.message}`);

      setCurrentRoom(null);
      setRoomData(null);
      setPlayers([]);
      setMessages([]);
      setChatInput("");
      setLocalPlayerInCell(false);
      setNotice("");
    });

  const sendMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runAction(async () => {
      if (!supabase || !currentRoom || !playerId) return;
      const text = chatInput.trim();
      const me = players.find((player) => player.id === playerId);
      if (!text || !me) return;
      const { error } = await supabase.from("joh_messages").insert({
        room_code: currentRoom,
        sender_name: me.name,
        message: text,
      });
      if (error) throw new Error(`Could not send message: ${error.message}`);
      setChatInput("");
    });
  };

  const isJack = Boolean(roomData?.jack_player_id && roomData.jack_player_id === playerId);
  const configured = Boolean(supabase);
  const autoStartedCountdown = useRef<string | null>(null);
  const autoResolvedGuessingCountdown = useRef<string | null>(null);

  useEffect(() => {
    const endsAt = roomData?.countdown_ends_at;
    if (
      !endsAt ||
      countdownSeconds !== 0 ||
      !me?.is_host ||
      roomData?.status !== "waiting" ||
      autoStartedCountdown.current === endsAt
    ) {
      return;
    }
    autoStartedCountdown.current = endsAt;
    void startGame();
  }, [countdownSeconds, me?.is_host, roomData?.countdown_ends_at, roomData?.status, startGame]);

  useEffect(() => {
    const endsAt = roomData?.countdown_ends_at;
    if (
      !endsAt ||
      countdownSeconds !== 0 ||
      !me?.is_host ||
      roomData?.status !== "voting" ||
      autoResolvedGuessingCountdown.current === endsAt
    ) {
      return;
    }
    autoResolvedGuessingCountdown.current = endsAt;
    void resolveRound();
  }, [countdownSeconds, me?.is_host, roomData?.countdown_ends_at, roomData?.status, resolveRound]);

  return (
    <main className={`container ${currentRoom ? "game-shell" : ""}`}>
      <header className="header">
        <h1>♥ JACK OF HEARTS</h1>
        <p>GAME: SOLITARY CONFINEMENT — DIFFICULTY: J♥</p>
      </header>

      <div className="game-notices">
        {notice && <p className="notice" role="status">{notice}</p>}
        {roomData?.status === "ended" && roomData.winner_side === null && (
          <p className="countdown-message" role="status" aria-live="polite">
            The host ended the game. Game over.
          </p>
        )}
        {!configured && (
          <p className="notice" role="alert">
            Supabase is not configured. Add the project URL and publishable key to <code>.env.local</code>, then restart the dev server.
          </p>
        )}
        {roomData?.status === "waiting" && roomData.countdown_ends_at && countdownSeconds !== null && (
          <p className="countdown-message" role="status" aria-live="polite">
            {countdownSeconds > 0
              ? `Game starts automatically in ${countdownSeconds} seconds. Card symbols will be assigned randomly.`
              : "Starting the game now..."}
          </p>
        )}
        {roomData?.status === "voting" && roomData.countdown_ends_at && countdownSeconds !== null && (
          <p className="countdown-message" role="status" aria-live="polite">
            {countdownSeconds > 0
              ? `Guessing ends in ${countdownSeconds} seconds. Wrong guesses will be eliminated automatically.`
              : "Revealing suits and eliminating wrong guesses now..."}
          </p>
        )}
      </div>

      {!currentRoom ? (
        <section className="card">
          <h2>Enter Borderland</h2>
          <label htmlFor="playerName">Player name</label>
          <input
            id="playerName"
            value={playerName}
            onChange={(event) => setPlayerName(event.target.value)}
            placeholder="Apna Player Name likhein..."
            maxLength={15}
          />
          <button onClick={createRoom} disabled={busy || !configured || !playerId}>Create New Room (Host)</button>
          <p className="separator">— OR JOIN WITH CODE —</p>
          <label htmlFor="roomCode">Room code</label>
          <input
            id="roomCode"
            value={roomCodeInput}
            onChange={(event) => setRoomCodeInput(event.target.value.toUpperCase())}
            placeholder="4-Letter Room Code (e.g. A7X9)"
            maxLength={6}
          />
          <button className="secondary" onClick={joinRoom} disabled={busy || !configured || !playerId}>Join Existing Room</button>
        </section>
      ) : (
        <>
          <div className="game-content">
            <section className="card room-bar game-room-bar">
              <div className="badges">
                <span className="badge">ROOM: <strong>{currentRoom}</strong></span>
                <span className="badge">ROUND {roomData?.round_number ?? 1}</span>
              </div>
              <span className={`badge role ${isJack ? "jack-role" : ""}`}>
                {roomData?.status === "waiting"
                  ? "ROLE: WAITING"
                  : isJack
                    ? "SECRET ROLE: JACK OF HEARTS ♥ (Survive & Deceive!)"
                    : "ROLE: PLAYER (Find & Eliminate the Jack!)"}
              </span>
            </section>

            <div className="game-layout">
              <section className="card game-stage">
                <div className="game-stage-heading">
                  <h2>Prison Hallway 2D Map</h2>
                  <p className="muted">Move with WASD. Enter the highlighted cell to make your suit guess.</p>
                </div>
                <RoomMap
                  key={currentRoom}
                  players={players}
                  playerId={playerId ?? ""}
                  status={roomData?.status ?? "waiting"}
                  disabled={roomData?.status === "ended" || !me?.is_alive}
                  onPositionChange={syncPlayerPosition}
                  onCellChange={setLocalPlayerInCell}
                />
              </section>

            <aside className="game-sidebar">
              <section className="card phase-card">
                <h2>{phaseTitle(roomData, players.length)}</h2>
                <p className="muted">{phaseDescription(roomData)}</p>
            {me?.is_host && roomData && (
              <div className="host-controls">
                {roomData.status === "waiting" && (
                  roomData.countdown_ends_at ? (
                    countdownSeconds === 0 ? (
                      <button disabled={busy} onClick={startGame}>Retry Starting Game</button>
                    ) : (
                      <button className="secondary" disabled={busy} onClick={cancelCountdown}>
                        Cancel Countdown
                      </button>
                    )
                  ) : (
                    <>
                      <label htmlFor="countdownDuration">Start game in</label>
                      <select
                        id="countdownDuration"
                        value={countdownDuration}
                        onChange={(event) => setCountdownDuration(event.target.value)}
                        disabled={busy}
                      >
                        <option value="20">20 seconds</option>
                        <option value="30">30 seconds</option>
                        <option value="custom">Custom</option>
                      </select>
                      {countdownDuration === "custom" && (
                        <>
                          <label htmlFor="customCountdown">Custom countdown (seconds)</label>
                          <input
                            id="customCountdown"
                            type="number"
                            min="1"
                            max="3600"
                            step="1"
                            value={customCountdownSeconds}
                            onChange={(event) => setCustomCountdownSeconds(event.target.value)}
                            disabled={busy}
                          />
                        </>
                      )}
                      {players.length < 3 && (
                        <p className="muted" role="status">
                          Waiting for {3 - players.length} more {3 - players.length === 1 ? "player" : "players"} to start.
                        </p>
                      )}
                      <button disabled={busy || players.length < 3} onClick={beginCountdown}>
                        Start Countdown
                      </button>
                    </>
                  )
                )}
                {roomData.status === "discussion" && (
                  <>
                    <label htmlFor="guessingDuration">Guessing time</label>
                    <select
                      id="guessingDuration"
                      value={guessingDuration}
                      onChange={(event) => setGuessingDuration(event.target.value)}
                      disabled={busy}
                    >
                      <option value="30">30 seconds</option>
                      <option value="60">60 seconds</option>
                      <option value="custom">Custom</option>
                    </select>
                    {guessingDuration === "custom" && (
                      <>
                        <label htmlFor="customGuessing">Custom guessing time (seconds)</label>
                        <input
                          id="customGuessing"
                          type="number"
                          min="1"
                          max="3600"
                          step="1"
                          value={customGuessingSeconds}
                          onChange={(event) => setCustomGuessingSeconds(event.target.value)}
                          disabled={busy}
                        />
                      </>
                    )}
                    <button disabled={busy} onClick={beginGuessingCountdown}>
                      End Discussion → Start Guessing Countdown
                    </button>
                  </>
                )}
                {roomData.status === "voting" && (
                  <button disabled={busy} onClick={resolveRound}>Reveal Suits & Eliminate Wrong Guesses</button>
                )}
                {roomData.status === "round_result" && (
                  <button disabled={busy} onClick={nextRound}>Start Next Round</button>
                )}
                {["waiting", "discussion", "voting", "round_result"].includes(roomData.status) && (
                  <button className="secondary" disabled={busy} onClick={endGame}>End Game</button>
                )}
                {roomData.status === "ended" && (
                  <button disabled={busy} onClick={startNewGame}>Start New Game (Same Room)</button>
                )}
              </div>
            )}
            {roomData?.status === "ended" && roomData.winner_side === null && (
              <button className="secondary" disabled={busy} onClick={leaveRoom}>Leave Room</button>
            )}
            {roomData?.status === "voting" && me?.is_alive && (
              <div className="voting-panel">
              <p className="cyan">
                {localPlayerInCell
                  ? "Cell locked. Apne collar ka suit guess karein (Galat guess = Elimination):"
                  : "Apne highlighted cell mein jaakar suit guess karein."}
              </p>
                <div className="suit-buttons">
                  {SUITS.map((suit, index) => (
                    <button
                      key={suit}
                      aria-label={`Guess ${SUIT_NAMES[index]}`}
                      aria-pressed={me.guessed_suit === suit}
                      className={`suit-button ${index === 1 || index === 2 ? "suit-red" : ""} ${me.guessed_suit === suit ? "selected" : ""}`}
                      disabled={busy || !localPlayerInCell}
                      onClick={() => void submitGuess(suit)}
                    >
                      {suit}
                    </button>
                  ))}
                </div>
                <p className="muted">
                  {me.guessed_suit
                    ? `Locked Suit: ${me.guessed_suit} (Host ke reveal karne ka wait karein)`
                    : "Koi suit select karein..."}
                </p>
              </div>
            )}
              </section>

              <section className="card players-card">
                <h2>Inmates & Suits <span className="muted">(Aapka suit hidden hai)</span></h2>
                <div className="grid">
                  {players.map((player) => {
                    const isMe = player.id === playerId;
                    const reveal = roomData?.status === "waiting" || !player.is_alive ||
                      roomData?.status === "round_result" || roomData?.status === "ended" || !isMe;
                    const suit = roomData?.status === "waiting" ? "—" : reveal ? player.current_suit ?? "?" : "?";
                    return (
                      <article className={`player-box ${player.is_alive ? "" : "dead"} ${isMe ? "me" : ""}`} key={player.id}>
                        <div className="player-name">{player.name}{isMe ? " (You)" : ""}</div>
                        <div className={`suit-display ${suit === "♥" || suit === "♦" ? "suit-red" : reveal ? "suit-black" : "suit-hidden"}`}>{suit}</div>
                        <div className={`player-status ${player.is_alive ? "alive" : "eliminated"}`}>
                          {player.is_alive ? "ALIVE" : "ELIMINATED 💀"}
                        </div>
                        {roomData?.status === "voting" && player.is_alive && (
                          <div className={`vote-status ${player.guessed_suit ? "locked" : ""}`}>
                            {player.guessed_suit ? "✔ Locked" : "⏳ Thinking..."}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>

              <section className="card chat-card">
                <h2>Prison Hallway Chat</h2>
                <div className="chat-box" aria-live="polite">
                  {messages.map((message) => (
                    <p className="chat-message" key={message.id}>
                      <span>{message.sender_name}:</span> {message.message}
                    </p>
                  ))}
                </div>
                <form className="chat-form" onSubmit={sendMessage}>
                  <input
                    aria-label="Chat message"
                    value={chatInput}
                    onChange={(event) => setChatInput(event.target.value)}
                    placeholder="Kisi ko unka suit batayein ya jhooth bolein..."
                    maxLength={500}
                  />
                  <button disabled={busy || !chatInput.trim()}>Send</button>
                </form>
              </section>
            </aside>
          </div>
          </div>
        </>
      )}
    </main>
  );
}

function phaseTitle(room: Room | null, playerCount: number): string {
  if (!room || room.status === "waiting") return `Lobby (${playerCount} Players Joined)`;
  if (room.status === "discussion") return "Phase 1: Hallway Discussion";
  if (room.status === "voting") return "Phase 2: Solitary Cell Guessing";
  if (room.status === "round_result") return "Round Results";
  if (room.winner_side === null) return "GAME OVER — Host ended the game";
  return room.winner_side === "players"
    ? "🎉 GAME CLEAR! Jack of Hearts Eliminate Ho Gaya!"
    : "💀 GAME OVER! Jack of Hearts Jeet Gaya!";
}

function phaseDescription(room: Room | null): string {
  if (!room || room.status === "waiting") return "Room code doston ke saath share karein. Host game start karega.";
  if (room.status === "discussion") return "Doors unlock ho gaye hain. Apna highlighted cell dhoondhein aur doosron ke suits ke baare mein chat karein.";
  if (room.status === "voting") return "Apne assigned cell ke andar jaakar hi apna suit lock kar sakte hain.";
  if (room.status === "round_result") return "Galat guess karne wale collars explode ho chuke hain!";
  if (room.winner_side === null) return "Host ne game end kar diya hai.";
  return "Host Start New Game button dabakar isi room mein dobara khel sakta hai.";
}
