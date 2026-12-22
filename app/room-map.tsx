"use client";

import { useEffect, useRef, useState } from "react";
import { Application, Container, Graphics, Text, type Ticker } from "pixi.js";

type MapPlayer = {
  id: string;
  name: string;
  is_host: boolean;
  is_alive: boolean;
  current_suit: "♠" | "♥" | "♦" | "♣" | null;
  position_x: number;
  position_y: number;
};

type Position = { x: number; y: number };
type GameStatus = "waiting" | "discussion" | "voting" | "round_result" | "ended";
type RoomMapProps = {
  players: MapPlayer[];
  playerId: string;
  status: GameStatus;
  disabled: boolean;
  onPositionChange: (position: Position) => void;
  onCellChange: (isInside: boolean) => void;
};
type Actor = {
  root: Container;
  label: Text;
  suitMarker: Text;
  displayedSuit: string;
  figure: Container;
  leftArm: Container;
  rightArm: Container;
  leftLeg: Container;
  rightLeg: Container;
  beam: Graphics;
  alive: boolean;
  eliminationStartedAt: number | null;
  walkPhase: number;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
};
type Wall = { x: number; y: number; width: number; height: number };
type Door = {
  graphic: Graphics;
  x: number;
  y: number;
  hingeSide: "left" | "right";
  isOpen: boolean;
};

type Cell = { x: number; y: number; width: number; height: number };

const WORLD_WIDTH = 1000;
const WORLD_HEIGHT = 800;
const PLAYER_RADIUS = 18;
const MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyA", "KeyS", "KeyD"]);
const PLAYER_COLORS = [0xff2a55, 0xffc857, 0x9d8bff, 0x61d6a5, 0xff8a50];
const CELL_COUNT = 6;

function getCell(index: number): Cell {
  const row = Math.floor(index / 2);
  const leftCell = index % 2 === 0;
  return {
    x: leftCell ? 45 : 725,
    y: 110 + row * 170,
    width: 230,
    height: 160,
  };
}

export default function RoomMap({
  players,
  playerId,
  status,
  disabled,
  onPositionChange,
  onCellChange,
}: RoomMapProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef({ players, playerId, status, disabled, onPositionChange, onCellChange });
  const [initError, setInitError] = useState("");

  useEffect(() => {
    latestRef.current = { players, playerId, status, disabled, onPositionChange, onCellChange };
  }, [players, playerId, status, disabled, onPositionChange, onCellChange]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let active = true;
    let initialized = false;
    let app: Application | null = null;
    let tickerHandler: ((ticker: Ticker) => void) | null = null;
    const keys = new Set<string>();

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      if (!MOVE_KEYS.has(event.code)) return;
      keys.add(event.code);
      event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
    const onBlur = () => keys.clear();

    const initialize = async () => {
      const application = new Application();
      app = application;
      try {
        await application.init({
          width: WORLD_WIDTH,
          height: WORLD_HEIGHT,
          resizeTo: mount,
          backgroundColor: 0x0b1118,
          antialias: true,
          autoDensity: true,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
        });
        initialized = true;
        if (!active) {
          application.destroy(true, { children: true });
          return;
        }

        application.canvas.setAttribute(
          "aria-label",
          "Top-down prison room map. Use WASD or arrow keys to move into your highlighted cell before guessing. Other players' suits appear above them; your own suit is hidden.",
        );
        application.canvas.tabIndex = 0;
        mount.appendChild(application.canvas);

        const world = new Container();
        world.sortableChildren = true;
        application.stage.addChild(world);
        const walls: Wall[] = [];
        const doors: Door[] = [];
        const actors = new Map<string, Actor>();
        let lastPositionSentAt = 0;
        let lastCellState: boolean | null = null;
        let highlightedCellIndex = -1;
        let doorsAreOpen = false;

        const drawWall = (x: number, y: number, width: number, height: number) => {
          walls.push({ x, y, width, height });
          world.addChild(
            new Graphics()
              .roundRect(x, y, width, height, 3)
              .fill(0x263542)
              .stroke({ width: 1, color: 0x5a7180 }),
          );
        };
        const addLabel = (label: string, x: number, y: number, color = 0xa9bbc7, size = 14) => {
          const text = new Text({
            text: label,
            style: { fontFamily: "Arial", fontSize: size, fill: color, fontWeight: "bold" },
          });
          text.anchor.set(0.5);
          text.position.set(x, y);
          world.addChild(text);
        };
        const renderDoor = (door: Door, isOpen: boolean) => {
          door.graphic.clear();
          if (isOpen) {
            const openX = door.hingeSide === "left" ? door.x - 50 : door.x + 5;
            door.graphic
              .roundRect(openX, door.y + 3, 48, 7, 3)
              .fill(0x92633e)
              .stroke({ width: 1, color: 0xe7bd7e });
            door.graphic.circle(door.x, door.y + 3, 4).fill(0xffd88f);
          } else {
            door.graphic
              .roundRect(door.x - 4, door.y, 8, 54, 3)
              .fill(0x92633e)
              .stroke({ width: 1, color: 0xe7bd7e });
            door.graphic.moveTo(door.x, door.y + 4).lineTo(door.x, door.y + 50)
              .stroke({ width: 1, color: 0x603e2b });
          }
          door.isOpen = isOpen;
        };
        const drawDoor = (x: number, y: number, hingeSide: Door["hingeSide"]) => {
          const door = { graphic: new Graphics(), x, y, hingeSide, isOpen: false };
          renderDoor(door, false);
          doors.push(door);
          world.addChild(door.graphic);
        };

        const floor = new Graphics().rect(25, 25, 950, 750).fill(0x17232c);
        for (let x = 40; x < WORLD_WIDTH; x += 40) {
          floor.moveTo(x, 25).lineTo(x, 775).stroke({ width: 1, color: 0x1c2a34 });
        }
        for (let y = 40; y < WORLD_HEIGHT; y += 40) {
          floor.moveTo(25, y).lineTo(975, y).stroke({ width: 1, color: 0x1c2a34 });
        }
        world.addChild(floor);

        drawWall(20, 20, 960, 8);
        drawWall(20, 772, 960, 8);
        drawWall(20, 20, 8, 760);
        drawWall(972, 20, 8, 760);

        const banner = new Graphics()
          .roundRect(225, 38, 550, 48, 8)
          .fill(0x202e39)
          .stroke({ width: 2, color: 0x00aebb });
        world.addChild(banner);
        addLabel("JACK OF HEARTS  •  PRISON HALL", 500, 62, 0x00f0ff, 17);
        walls.push({ x: 225, y: 38, width: 550, height: 48 });

        const roomTop = 105;
        const roomHeight = 170;
        for (let index = 0; index < 3; index += 1) {
          const y = roomTop + index * roomHeight;
          const roomFloorColor = index % 2 === 0 ? 0x1b2a34 : 0x1a2832;
          world.addChild(new Graphics().rect(45, y + 5, 230, roomHeight - 5).fill(roomFloorColor));
          world.addChild(new Graphics().rect(725, y + 5, 230, roomHeight - 5).fill(roomFloorColor));

          drawWall(40, y, 240, 5);
          drawWall(720, y, 240, 5);
          if (index === 2) {
            drawWall(40, y + roomHeight, 240, 5);
            drawWall(720, y + roomHeight, 240, 5);
          }

          drawWall(40, y, 5, roomHeight);
          drawWall(955, y, 5, roomHeight);
          drawWall(275, y, 5, 55);
          drawWall(275, y + 115, 5, 55);
          drawWall(720, y, 5, 55);
          drawWall(720, y + 115, 5, 55);
          drawDoor(275, y + 58, "left");
          drawDoor(720, y + 58, "right");

          if (index < 2) {
            drawWall(40, y + roomHeight, 240, 5);
            drawWall(720, y + roomHeight, 240, 5);
          }

          addLabel(`CELL 0${index * 2 + 1}`, 95, y + 25, 0x8298a7, 12);
          addLabel(`CELL 0${index * 2 + 2}`, 905, y + 25, 0x8298a7, 12);

          const leftDesk = new Graphics()
            .roundRect(70, y + 72, 72, 30, 5)
            .fill(0x293d49)
            .stroke({ width: 1, color: 0x627987 });
          const rightDesk = new Graphics()
            .roundRect(858, y + 72, 72, 30, 5)
            .fill(0x293d49)
            .stroke({ width: 1, color: 0x627987 });
          world.addChild(leftDesk, rightDesk);
          walls.push(
            { x: 70, y: y + 72, width: 72, height: 30 },
            { x: 858, y: y + 72, width: 72, height: 30 },
          );
        }

        const cellHighlight = new Graphics();
        const cellCaption = new Text({
          text: "YOUR CELL",
          style: { fontFamily: "Arial", fontSize: 13, fill: 0x00f0ff, fontWeight: "bold" },
        });
        cellCaption.anchor.set(0.5);
        cellCaption.visible = false;
        world.addChild(cellHighlight, cellCaption);

        const makeActor = (player: MapPlayer): Actor => {
          const isLocalPlayer = player.id === latestRef.current.playerId;
          const displayedSuit = isLocalPlayer ? "?" : player.current_suit ?? "?";
          const color = isLocalPlayer
            ? 0x00f0ff
            : PLAYER_COLORS[Math.abs(player.id.charCodeAt(0)) % PLAYER_COLORS.length];
          const root = new Container();
          const shadow = new Graphics().ellipse(0, 5, 17, 7).fill({ color: 0x05080a, alpha: 0.65 });

          const leftLeg = new Container();
          leftLeg.position.set(-7, -10);
          leftLeg.addChild(
            new Graphics()
              .roundRect(-5, 0, 10, 28, 4)
              .fill(0x263542)
              .stroke({ width: 1, color: 0x8298a7 }),
            new Graphics().roundRect(-6, 21, 12, 8, 3).fill(0x111820),
          );
          const rightLeg = new Container();
          rightLeg.position.set(7, -10);
          rightLeg.addChild(
            new Graphics()
              .roundRect(-5, 0, 10, 28, 4)
              .fill(0x263542)
              .stroke({ width: 1, color: 0x8298a7 }),
            new Graphics().roundRect(-6, 21, 12, 8, 3).fill(0x111820),
          );

          const leftArm = new Container();
          leftArm.position.set(-13, -35);
          leftArm.addChild(
            new Graphics()
              .roundRect(-4, 0, 8, 25, 4)
              .fill(0xd5a47f)
              .stroke({ width: 1, color: 0x724b38 }),
            new Graphics().circle(0, 25, 4).fill(0xd5a47f),
          );
          const rightArm = new Container();
          rightArm.position.set(13, -35);
          rightArm.addChild(
            new Graphics()
              .roundRect(-4, 0, 8, 25, 4)
              .fill(0xd5a47f)
              .stroke({ width: 1, color: 0x724b38 }),
            new Graphics().circle(0, 25, 4).fill(0xd5a47f),
          );

          const figure = new Container();
          figure.addChild(
            leftLeg,
            rightLeg,
            leftArm,
            rightArm,
            new Graphics()
              .roundRect(-14, -41, 28, 37, 7)
              .fill(color)
              .stroke({ width: 2, color: 0xe5edf2 }),
            new Graphics()
              .roundRect(-8, -39, 16, 5, 2)
              .fill(0xe5edf2)
              .roundRect(-2, -34, 4, 25, 2)
              .fill(0x283642),
            new Graphics()
              .circle(0, -52, 11)
              .fill(0xd5a47f)
              .stroke({ width: 2, color: 0xe5edf2 })
              .roundRect(-11, -60, 22, 8, 4)
              .fill(0x202a32),
          );

          const suitBadge = new Graphics()
            .roundRect(-15, -86, 30, 26, 7)
            .fill(0x0d151c)
            .stroke({ width: 1, color: isLocalPlayer ? 0x00f0ff : 0x627987 });
          const suitMarker = new Text({
            text: displayedSuit,
            style: {
              fontFamily: "Arial",
              fontSize: 17,
              fill: isLocalPlayer ? 0x00f0ff : suitColor(player.current_suit),
              fontWeight: "bold",
            },
          });
          suitMarker.anchor.set(0.5);
          suitMarker.y = -73;

          const label = new Text({
            text: player.is_host ? `${player.name} ★` : player.name,
            style: { fontFamily: "Arial", fontSize: 13, fill: 0xe5edf2, fontWeight: "bold" },
          });
          label.anchor.set(0.5);
          label.y = 23;
          const beam = new Graphics();
          beam.visible = false;
          root.addChild(shadow, suitBadge, suitMarker, figure, label, beam);
          root.position.set(player.position_x, player.position_y);
          root.zIndex = player.position_y;
          world.addChild(root);
          return {
            root,
            label,
            suitMarker,
            displayedSuit,
            figure,
            leftArm,
            rightArm,
            leftLeg,
            rightLeg,
            beam,
            alive: player.is_alive,
            eliminationStartedAt: null,
            walkPhase: Math.random() * Math.PI * 2,
            x: player.position_x,
            y: player.position_y,
            targetX: player.position_x,
            targetY: player.position_y,
          };
        };

        const syncActors = () => {
          const currentPlayers = latestRef.current.players;
          const playerIds = new Set(currentPlayers.map((player) => player.id));
          const localPlayerIndex = currentPlayers.findIndex((player) => player.id === latestRef.current.playerId);
          const localCellIndex = localPlayerIndex < 0 ? -1 : localPlayerIndex % CELL_COUNT;
          if (localCellIndex !== highlightedCellIndex) {
            highlightedCellIndex = localCellIndex;
            cellHighlight.clear();
            if (localCellIndex >= 0) {
              const cell = getCell(localCellIndex);
              cellHighlight
                .rect(cell.x + 3, cell.y + 3, cell.width - 6, cell.height - 6)
                .stroke({ width: 3, color: 0x00f0ff, alpha: 0.85 });
              cellCaption.position.set(cell.x + cell.width / 2, cell.y + 46);
              cellCaption.visible = true;
            } else {
              cellCaption.visible = false;
            }
          }
          for (const [id, actor] of actors) {
            if (playerIds.has(id)) continue;
            world.removeChild(actor.root);
            actor.root.destroy({ children: true });
            actors.delete(id);
          }

          for (const player of currentPlayers) {
            const existing = actors.get(player.id);
            if (!existing) {
              actors.set(player.id, makeActor(player));
              continue;
            }
            const labelText = player.is_host ? `${player.name} ★` : player.name;
            if (existing.label.text !== labelText) existing.label.text = labelText;
            if (existing.alive && !player.is_alive) {
              existing.eliminationStartedAt = performance.now();
              existing.beam.visible = true;
            } else if (!existing.alive && player.is_alive) {
              existing.eliminationStartedAt = null;
              existing.beam.visible = false;
            }
            existing.alive = player.is_alive;
            existing.figure.alpha = player.is_alive ? 1 : 0.4;
            const isLocalPlayer = player.id === latestRef.current.playerId;
            const displayedSuit = isLocalPlayer ? "?" : player.current_suit ?? "?";
            if (existing.displayedSuit !== displayedSuit) {
              existing.displayedSuit = displayedSuit;
              existing.suitMarker.text = displayedSuit;
              existing.suitMarker.style.fill = isLocalPlayer
                ? 0x00f0ff
                : suitColor(player.current_suit);
            }
            if (player.id !== latestRef.current.playerId) {
              existing.targetX = player.position_x;
              existing.targetY = player.position_y;
            }
          }
        };

        const collides = (x: number, y: number) => {
          const collidesWith = (wall: Wall) => {
            const nearestX = Math.max(wall.x, Math.min(x, wall.x + wall.width));
            const nearestY = Math.max(wall.y, Math.min(y, wall.y + wall.height));
            const dx = x - nearestX;
            const dy = y - nearestY;
            return dx * dx + dy * dy < PLAYER_RADIUS * PLAYER_RADIUS;
          };
          return walls.some(collidesWith) || (
            !doorsAreOpen && doors.some((door) =>
              collidesWith({ x: door.x - 4, y: door.y, width: 8, height: 54 }),
            )
          );
        };

        tickerHandler = (ticker) => {
          syncActors();
          const openDoors = latestRef.current.status !== "waiting";
          if (openDoors !== doorsAreOpen) {
            doorsAreOpen = openDoors;
            for (const door of doors) renderDoor(door, doorsAreOpen);
          }
          const delta = Math.min(ticker.deltaTime, 2);
          const currentPlayerId = latestRef.current.playerId;
          const localActor = actors.get(currentPlayerId);
          let moved = false;

          if (localActor && !latestRef.current.disabled) {
            let dx = Number(keys.has("ArrowRight") || keys.has("KeyD")) -
              Number(keys.has("ArrowLeft") || keys.has("KeyA"));
            let dy = Number(keys.has("ArrowDown") || keys.has("KeyS")) -
              Number(keys.has("ArrowUp") || keys.has("KeyW"));
            if (dx !== 0 && dy !== 0) {
              dx *= Math.SQRT1_2;
              dy *= Math.SQRT1_2;
            }
            const distance = 2.6 * delta;
            if (dx !== 0 && !collides(localActor.x + dx * distance, localActor.y)) {
              localActor.x += dx * distance;
              moved = true;
            }
            if (dy !== 0 && !collides(localActor.x, localActor.y + dy * distance)) {
              localActor.y += dy * distance;
              moved = true;
            }
            if (moved) {
              localActor.root.position.set(localActor.x, localActor.y);
              localActor.root.zIndex = localActor.y;
              const now = performance.now();
              if (now - lastPositionSentAt >= 180) {
                lastPositionSentAt = now;
                latestRef.current.onPositionChange({ x: localActor.x, y: localActor.y });
              }
            }
          }

          for (const [id, actor] of actors) {
            let isWalking = id === currentPlayerId ? moved : false;
            if (id !== currentPlayerId) {
              const distanceToTarget = Math.hypot(actor.targetX - actor.x, actor.targetY - actor.y);
              isWalking = distanceToTarget > 1;
              actor.x += (actor.targetX - actor.x) * Math.min(0.25 * delta, 1);
              actor.y += (actor.targetY - actor.y) * Math.min(0.25 * delta, 1);
              actor.root.position.set(actor.x, actor.y);
              actor.root.zIndex = actor.y;
            }

            actor.walkPhase += delta * (isWalking ? 0.38 : 0.045);
            const stride = isWalking ? Math.sin(actor.walkPhase) * 0.62 : Math.sin(actor.walkPhase) * 0.025;
            actor.leftLeg.rotation = stride;
            actor.rightLeg.rotation = -stride;
            actor.leftArm.rotation = -stride * 0.75;
            actor.rightArm.rotation = stride * 0.75;
            actor.figure.position.y = isWalking ? Math.abs(Math.sin(actor.walkPhase)) * 1.5 : 0;

            if (actor.eliminationStartedAt !== null) {
              const elapsed = performance.now() - actor.eliminationStartedAt;
              const descent = Math.min(elapsed / 420, 1);
              const beamLength = 180 * descent;
              actor.beam.clear();
              actor.beam
                .rect(-15, -150, 30, beamLength)
                .fill({ color: 0xff244f, alpha: 0.28 })
                .rect(-3, -150, 6, beamLength)
                .fill({ color: 0xffe6eb, alpha: 0.9 });
              if (elapsed >= 760) {
                actor.beam.visible = false;
                actor.eliminationStartedAt = null;
                actor.figure.alpha = 0.4;
              } else {
                actor.beam.visible = true;
                actor.figure.alpha = elapsed < 420 ? 1 : Math.max(0.4, 1 - (elapsed - 420) / 340);
              }
            }
          }

          let insideAssignedCell = false;
          if (localActor && latestRef.current.status === "voting") {
            const localIndex = latestRef.current.players.findIndex(
              (player) => player.id === currentPlayerId,
            );
            if (localIndex >= 0) {
              const cell = getCell(localIndex % CELL_COUNT);
              insideAssignedCell =
                localActor.x > cell.x + PLAYER_RADIUS &&
                localActor.x < cell.x + cell.width - PLAYER_RADIUS &&
                localActor.y > cell.y + PLAYER_RADIUS &&
                localActor.y < cell.y + cell.height - PLAYER_RADIUS;
            }
          }
          if (lastCellState !== insideAssignedCell) {
            lastCellState = insideAssignedCell;
            latestRef.current.onCellChange(insideAssignedCell);
          }

          const scale = Math.min(
            application.screen.width / WORLD_WIDTH,
            application.screen.height / WORLD_HEIGHT,
          );
          world.scale.set(scale);
          world.position.set(
            (application.screen.width - WORLD_WIDTH * scale) / 2,
            (application.screen.height - WORLD_HEIGHT * scale) / 2,
          );
          world.sortChildren();
        };

        application.ticker.add(tickerHandler);
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);
      } catch (error) {
        if (initialized) {
          application.destroy(true, { children: true });
          initialized = false;
        }
        if (active) {
          setInitError(error instanceof Error ? error.message : "Could not initialize the room map.");
        }
      }
    };

    void initialize();
    return () => {
      active = false;
      keys.clear();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      if (app && initialized) {
        if (tickerHandler) app.ticker.remove(tickerHandler);
        app.destroy(true, { children: true });
      }
    };
  }, []);

  return (
    <div className="room-map-shell">
      <p className="room-map-instructions">
        Move with <strong>WASD</strong> or <strong>arrow keys</strong>. Enter your highlighted cell to guess.
      </p>
      {initError ? (
        <p className="notice" role="alert">Could not load the 2D map: {initError}</p>
      ) : (
        <div className="room-map-viewport" ref={mountRef} />
      )}
    </div>
  );
}

function suitColor(suit: MapPlayer["current_suit"]): number {
  if (suit === "♥" || suit === "♦") return 0xff5c7c;
  if (suit === "♠" || suit === "♣") return 0xe5edf2;
  return 0x8298a7;
}
