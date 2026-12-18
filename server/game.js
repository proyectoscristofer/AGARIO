// Motor del juego: estado, física, IA de bots y lógica de comer/dividir/fusionar

const CONFIG = require('./config');

// ---------- Utilidades ----------
const rand = (min, max) => min + Math.random() * (max - min);
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const dist2 = (ax, ay, bx, by) => {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
};

// Masa -> radio (fórmula estándar de agar.io)
function massToRadius(mass) {
  return Math.sqrt(mass) * 4;
}

// Radio -> masa
function radiusToMass(radius) {
  return (radius / 4) * (radius / 4);
}

// Tope de masa: evita que una célula crezca sin límite (lo que dispararía el
// radio y explotaría el número de buckets del SpatialHash por tick).
function capMass(mass) {
  return Math.min(mass, CONFIG.MAX_MASS);
}

// Velocidad según masa
function speedFromMass(mass) {
  return CONFIG.BASE_SPEED * Math.pow(mass, -CONFIG.SPEED_DECAY);
}

// ---------- Spatial Hash (para colisiones eficientes) ----------
class SpatialHash {
  constructor(cellSize) {
    this.cellSize = cellSize;
    this.grid = new Map();
  }

  _key(cx, cy) {
    return cx + ',' + cy;
  }

  clear() {
    this.grid.clear();
  }

  insert(entity) {
    const r = entity.radius || 1;
    const minX = Math.floor((entity.x - r) / this.cellSize);
    const maxX = Math.floor((entity.x + r) / this.cellSize);
    const minY = Math.floor((entity.y - r) / this.cellSize);
    const maxY = Math.floor((entity.y + r) / this.cellSize);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const key = this._key(cx, cy);
        if (!this.grid.has(key)) this.grid.set(key, []);
        this.grid.get(key).push(entity);
      }
    }
  }

  query(x, y, radius) {
    const results = [];
    const minX = Math.floor((x - radius) / this.cellSize);
    const maxX = Math.floor((x + radius) / this.cellSize);
    const minY = Math.floor((y - radius) / this.cellSize);
    const maxY = Math.floor((y + radius) / this.cellSize);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const bucket = this.grid.get(this._key(cx, cy));
        if (bucket) results.push(...bucket);
      }
    }
    return results;
  }
}

// ---------- Entidades ----------
class Food {
  constructor(x, y) {
    this.id = 'f' + (++Food._seq);
    this.x = x;
    this.y = y;
    this.mass = CONFIG.FOOD_MASS;
    this.radius = CONFIG.FOOD_RADIUS;
    this.color = CONFIG.SKINS[randInt(0, CONFIG.SKINS.length - 1)].color;
    this.type = 'food';
  }
}
Food._seq = 0;

class Pellet {
  constructor(x, y) {
    this.id = 'p' + (++Pellet._seq);
    this.x = x;
    this.y = y;
    this.mass = CONFIG.PELLET_MASS;
    this.radius = CONFIG.PELLET_RADIUS;
    this.color = '#ffffff';
    this.type = 'pellet';
  }
}
Pellet._seq = 0;

class Virus {
  constructor(x, y) {
    this.id = 'v' + (++Virus._seq);
    this.x = x;
    this.y = y;
    this.mass = CONFIG.VIRUS_MASS;
    this.radius = CONFIG.VIRUS_RADIUS;
    this.color = '#2f9e44';
    this.type = 'virus';
    this.eaten = 0; // cuántas veces ha sido comido
  }
}
Virus._seq = 0;

// Power-up: al comerlo da una habilidad de un solo uso
class PowerUp {
  constructor(x, y, kind) {
    this.id = 'pu' + (++PowerUp._seq);
    this.x = x;
    this.y = y;
    this.kind = kind || 'splitter'; // tipo de habilidad
    this.radius = CONFIG.POWERUP_RADIUS;
    this.color = '#ff6b6b'; // rojo para el divisor
    this.type = 'powerup';
    this.respawnAt = 0; // timestamp para reaparecer
  }
}
PowerUp._seq = 0;

// Centinela: entidad que busca power-ups por el mapa y los lleva al jugador.
// Va al power-up más cercano, lo recoge y lo entrega al dueño.
class Sentinel {
  constructor(owner, x, y) {
    this.id = 's' + (++Sentinel._seq);
    this.owner = owner; // jugador al que sirve
    this.x = x;
    this.y = y;
    this.radius = 14;
        this.speed = 2.6; // más lento: camina pausadamente por el mapa
    this.carrying = null; // power-up que está llevando {id, x, y, kind}
    this.state = 'search'; // 'search' | 'collect' | 'deliver'
    this.targetPu = null; // power-up objetivo
    this.lastThink = 0;
    this.color = '#4dabf7'; // azul claro
    this.type = 'sentinel';
  }

  // Buscar el power-up activo más cercano
  findNearestPowerUp(game) {
    let best = null;
    let bestD2 = Infinity;
    for (const pu of game.powerups.values()) {
      if (pu.respawnAt) continue; // no activo
      const d2 = dist2(this.x, this.y, pu.x, pu.y);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = pu;
      }
    }
    return best;
  }

  // Buscar el centro del jugador (para entregar)
  ownerCenter() {
    if (this.owner.cells.length === 0) return null;
    let tx = 0, ty = 0, tm = 0;
    for (const c of this.owner.cells) {
      tx += c.x * c.mass;
      ty += c.y * c.mass;
      tm += c.mass;
    }
    if (tm === 0) return null;
    return { x: tx / tm, y: ty / tm };
  }

  // Mover hacia un punto
  moveToward(tx, ty) {
    const dx = tx - this.x;
    const dy = ty - this.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    this.x += (dx / d) * this.speed;
    this.y += (dy / d) * this.speed;
    // Mantener dentro del mundo
    this.x = clamp(this.x, this.radius, CONFIG.WORLD_SIZE - this.radius);
    this.y = clamp(this.y, this.radius, CONFIG.WORLD_SIZE - this.radius);
  }

  // Actualizar el centinela (llamado en el tick del juego)
  update(game, now) {
    // Si el dueño murió, no hacer nada (se limpia aparte)
    if (this.owner.cells.length === 0) return;

    // Pensar cada 300ms (elegir objetivo)
    if (now - this.lastThink > 300) {
      this.lastThink = now;

      if (this.state === 'search' || this.state === 'collect') {
        // Buscar el power-up más cercano
        const pu = this.findNearestPowerUp(game);
        if (pu) {
          this.targetPu = pu;
          this.state = 'collect';
        } else {
          this.state = 'search';
          this.targetPu = null;
        }
      }

      // Si está llevando un power-up, ir a entregarlo
      if (this.carrying) {
        this.state = 'deliver';
      }
    }

    if (this.state === 'collect' && this.targetPu) {
      // Ir hacia el power-up
      this.moveToward(this.targetPu.x, this.targetPu.y);
      // ¿Llegó? Recogerlo
      const d2 = dist2(this.x, this.y, this.targetPu.x, this.targetPu.y);
      const collectDist = this.radius + this.targetPu.radius + 4;
      if (d2 < collectDist * collectDist) {
        this.carrying = {
          id: this.targetPu.id,
          x: this.targetPu.x,
          y: this.targetPu.y,
          kind: this.targetPu.kind
        };
        // Marcar el power-up como recogido (respawn)
        this.targetPu.respawnAt = now + CONFIG.POWERUP_RESPAWN_MS;
        this.targetPu = null;
        this.state = 'deliver';
      }
    } else if (this.state === 'deliver' && this.carrying) {
      // Ir hacia el jugador
      const center = this.ownerCenter();
      if (center) {
        this.moveToward(center.x, center.y);
        // ¿Llegó al jugador? Entregar el power-up
        const d2 = dist2(this.x, this.y, center.x, center.y);
        const deliverDist = this.radius + 30;
        if (d2 < deliverDist * deliverDist) {
          // Entregar: dar el misil al jugador
          if (this.carrying.kind === 'splitter') {
            this.owner.splitterCount++;
          }
          this.carrying = null;
          this.state = 'search';
        }
      }
    } else {
      // En estado 'search': deambular hacia el centro del mapa
      const center = this.ownerCenter();
      if (center) {
        // Deambular alrededor del jugador
        const wanderAngle = now / 2000 + this.id.length;
        const wx = center.x + Math.cos(wanderAngle) * 150;
        const wy = center.y + Math.sin(wanderAngle) * 150;
        this.moveToward(wx, wy);
      }
    }
  }
}
Sentinel._seq = 0;

// Proyectil disparado por el poder de división
class Projectile {
  constructor(owner, x, y, dirX, dirY, guided = false, kind = 'splitter') {
    this.id = 'pr' + (++Projectile._seq);
    this.owner = owner; // jugador que lo disparó
    this.x = x;
    this.y = y;
    this.kind = kind; // 'splitter' (misil) | 'web' (telaraña)
    this.vx = dirX * (kind === 'web' ? CONFIG.WEB_SPEED : CONFIG.PROJECTILE_SPEED);
    this.vy = dirY * (kind === 'web' ? CONFIG.WEB_SPEED : CONFIG.PROJECTILE_SPEED);
    this.radius = kind === 'web' ? CONFIG.WEB_RADIUS : CONFIG.PROJECTILE_RADIUS;
    this.color = kind === 'web' ? '#c0c0c0' : (guided ? '#ffd43b' : '#ff6b6b'); // plateado si es telaraña
    this.type = 'projectile';
    this.traveled = 0; // distancia recorrida
    this.startX = x;
    this.startY = y;
    this.guided = guided; // misil teledirigido (pasiva con 5 misiles)
  }
}
Projectile._seq = 0;

// Una célula individual de un jugador o bot
class Cell {
  constructor(owner, x, y, mass) {
    this.id = 'c' + (++Cell._seq);
    this.owner = owner; // referencia al jugador/bot
    this.x = x;
    this.y = y;
    this.mass = mass;
    this.radius = massToRadius(mass);
    this.vx = 0;
    this.vy = 0;
    this.splitTime = 0; // timestamp de la última división (para merge)
    this.isNew = true; // para no comer nada en el primer tick
    // Telaraña: si la célula está enganchada a un jugador
    this.web = null; // { ownerId, until, pullX, pullY }
  }
}
Cell._seq = 0;

// ---------- Jugador ----------
class Player {
  constructor(id, name, skinIndex) {
    this.id = id;
    this.name = name;
    this.skinIndex = skinIndex;
    this.color = CONFIG.SKINS[skinIndex].color;
    this.cells = [];
    this.targetX = 0;
    this.targetY = 0;
    this.mouseDown = false;
    this.spaceDown = false;
    this.wDown = false;
        this.turboDown = false;
    this.lastEject = 0;
    this.lastSplit = 0;
    this.alive = true;
    this.deathTime = 0;
        this.deathNotified = false; // para avisar al cliente una sola vez
    this.score = 0;
    this.isBot = false;
        // Turbo (poder especial)
        this.turboActive = false; // si el turbo está activo
        this.turboEnd = 0; // timestamp de fin del turbo
        this.lastTurbo = 0; // timestamp del último uso (para cooldown)
        // Poder de proyectil divisor (acumulable: cada power-up suma un misil)
        this.splitterCount = 0; // cuántos misiles tiene disponibles
        this.lastProjectile = 0; // timestamp del último disparo
        this.guidedTarget = null; // célula objetivo del misil teledirigido {id, x, y}
        // Poder de telaraña (acumulable: cada power-up suma una telaraña)
        this.webCount = 0; // cuántas telarañas tiene disponibles
        this.lastWeb = 0; // timestamp del último disparo de telaraña
                this.sentinelCooldown = 0; // timestamp desde el que se puede volver a crear un centinela
                        this.killerId = null; // id del jugador que lo comió (para transferir saldo)
                        this.moneyEarned = 0; // dinero ganado en la partida (entradas de los comidos)
                  }

  get totalMass() {
    return this.cells.reduce((s, c) => s + c.mass, 0);
  }

  get center() {
    if (this.cells.length === 0) return { x: 0, y: 0 };
    let tx = 0;
    let ty = 0;
    let tm = 0;
    for (const c of this.cells) {
      tx += c.x * c.mass;
      ty += c.y * c.mass;
      tm += c.mass;
    }
    return { x: tx / tm, y: ty / tm };
  }
}

// ---------- Bot (subclase de Player con IA adaptativa) ----------
class Bot extends Player {
  constructor(id, name, skinIndex) {
    super(id, name, skinIndex);
    this.isBot = true;
    this.nextThink = 0;
    this.nextLearn = 0;

    // Parámetros adaptativos (se ajustan con el aprendizaje)
    this.aggression = rand(0.3, 1);       // 0-1: qué tan agresivo es al perseguir
    this.turboUse = rand(0.2, 0.8);       // 0-1: qué tan seguido usa el turbo
    this.splitterUse = rand(0.2, 0.8);    // 0-1: qué tan seguido usa el proyectil divisor
    this.splitFrequency = rand(0.002, 0.01); // probabilidad de dividirse por think
    this.riskTolerance = rand(0.3, 0.9);  // 0-1: cuánto riesgo acepta (huir tarde o temprano)

    // Memoria de desempeño para el aprendizaje
    this.performance = []; // últimas evaluaciones {delta, kills, deaths}
    this.lastMass = this.totalMass;
    this.lastLearnTime = 0;
    this.kills = 0;
    this.deaths = 0;
    this.respawnCount = 0;
  }

  // Evaluar desempeño reciente y ajustar parámetros (aprendizaje por refuerzo)
  learn(now) {
    const delta = this.totalMass - this.lastMass;
    this.lastMass = this.totalMass;

    // Guardar evaluación
    this.performance.push({ delta, kills: this.kills, deaths: this.deaths });
    if (this.performance.length > CONFIG.BOT_MEMORY) this.performance.shift();

    // Promedio ponderado (más peso a lo reciente)
    let totalDelta = 0;
    let totalKills = 0;
    let totalDeaths = 0;
    let weightSum = 0;
    for (let i = 0; i < this.performance.length; i++) {
      const w = i + 1; // más peso a lo reciente
      const p = this.performance[i];
      totalDelta += p.delta * w;
      totalKills += p.kills * w;
      totalDeaths += p.deaths * w;
      weightSum += w;
    }
    const avgDelta = totalDelta / weightSum;
    const avgKills = totalKills / weightSum;
    const avgDeaths = totalDeaths / weightSum;

    // Reiniciar contadores del periodo
    this.kills = 0;
    this.deaths = 0;

    // Señal de recompensa: ganar masa y matar es bueno, morir es malo
    const reward = avgDelta * 0.01 + avgKills * 2 - avgDeaths * 3;
    const lr = CONFIG.BOT_LEARN_RATE;

    // Ajustar parámetros según la recompensa (reforzar lo que funciona)
    // Si ganó masa: más agresivo, más turbo, más proyectil, más división
    // Si perdió masa/murió: más cauto, menos gasto de recursos
    this.aggression = clamp(this.aggression + reward * lr * 0.5, 0.1, 1.5);
    this.turboUse = clamp(this.turboUse + reward * lr * 0.3, 0.05, 1);
    this.splitterUse = clamp(this.splitterUse + reward * lr * 0.3, 0.05, 1);
    this.splitFrequency = clamp(this.splitFrequency + reward * lr * 0.002, 0.001, 0.02);
    this.riskTolerance = clamp(this.riskTolerance + reward * lr * 0.3, 0.1, 1);

    this.lastLearnTime = now;
  }
}

// ---------- El juego ----------
class Game {
  constructor(entryFee) {
    this.entryFee = entryFee || 0; // costo de entrada de la sala (BS o USDT)
    this.players = new Map(); // id -> Player
    this.disconnectedPlayers = new Map(); // id -> Player (para reanudar partida)
    this.sentinels = new Map(); // id -> Sentinel (buscan power-ups para el jugador)
    this.food = new Map();
    this.pellets = new Map();
    this.viruses = new Map();
    this.powerups = new Map();
    this.projectiles = new Map();
    this.cellHash = new SpatialHash(200);
    this.foodHash = new SpatialHash(200);
    this.virusHash = new SpatialHash(200);
    this.tick = 0;
        this.lastTime = Date.now();
        this.mode = CONFIG.MODES.PVP; // modo por defecto (PVP sin bots)

        // ---------- Zona segura (estilo Fortnite) ----------
        // Cada partida dura 10 minutos: la zona se encoge gradualmente desde
        // el tamaño completo del mundo hasta un círculo pequeño.
        this.zone = {
          active: false,        // se activa cuando entra el primer jugador
          startTime: 0,         // timestamp de inicio de la partida
          duration: 10 * 60 * 1000, // 10 minutos
          // Centro de la zona (se elige al azar al iniciar)
          cx: CONFIG.WORLD_SIZE / 2,
          cy: CONFIG.WORLD_SIZE / 2,
          // Radio inicial (cubre todo el mundo: diagonal/2)
          startRadius: Math.sqrt(2) * CONFIG.WORLD_SIZE / 2,
          // Radio final (zona pequeña al final)
          endRadius: 300,
          // Radio actual (se interpola con el tiempo)
          radius: Math.sqrt(2) * CONFIG.WORLD_SIZE / 2,
          // Daño por segundo fuera de la zona
          damagePerSec: 30,
          // Último tick en que se aplicó daño
          lastDamageTick: 0
        };

                  // ---------- Puertas de salida ----------
                  // Aparecen aleatoriamente cada 3 minutos. Permiten salir de la partida
                  // con el dinero recolectado sin esperar al final.
                  this.exits = {
                    active: false,       // se activa cuando entra el primer jugador
                    startTime: 0,        // timestamp de inicio
                    interval: 3 * 60 * 1000, // cada 3 minutos
                    lastSpawn: 0,        // último spawn
                    doors: []            // [{ id, x, y, r, expiresAt }]
                  };

                                    // ---------- Estado de la partida ----------
                                    // Una vez que un jugador muere, la sala queda "en partida" y
                                    // no se puede volver a entrar hasta que la partida termine
                                    // (cuando solo queda un jugador o se acaba el tiempo).
                                    this.match = {
                                      active: false,       // true cuando hay una partida en curso
                                      startTime: 0,        // timestamp de inicio de la partida
                                      ended: false,        // true cuando la partida terminó
                                      endTime: 0,          // timestamp del fin
                                                                          deadPlayers: new Set(), // usernames que murieron en esta partida
                                                                          exitedPlayers: new Set(), // usernames que salieron voluntariamente (no pueden volver)
                                                                                                              respawned: new Set(), // usernames que ya reaparecieron (máx 1 vez)
                                                                                                              participants: new Map(), // id -> {name, username, isBot, entryFee, peakMass, moneyEarned} (snapshot final)
                                                                                                              winner: null,            // jugador ganador (si un humano ganó la ronda)
                                                                                                              overEmitted: false       // evita emitir game_over más de una vez por partida
                                                                                                            };

                                    // ---------- Lobby ----------
                                    // Ventana de 3 minutos para que los jugadores entren.
                                    // Al cumplirse el tiempo (o llenarse con 15 jugadores),
                                    // la entrada se cierra y empieza la partida.
                                    this.lobby = {
                                      open: false,         // true mientras se aceptan jugadores
                                      startTime: 0,        // timestamp de apertura del lobby
                                      duration: CONFIG.LOBBY_DURATION, // 3 minutos
                                      closed: false        // true cuando la entrada se cerró
                                    };

                                    // ---------- Cooldown de reentrada ----------
                                    // Cuando un jugador sale de la sala, no puede volver a
                                    // entrar durante 2 minutos. username -> timestamp de salida
                                    this.rejoinCooldowns = new Map();

                          this.spawnFood();
        this.spawnViruses();
        this.spawnPellets();
        this.spawnPowerUps();
      }

  // Configurar el modo de juego. Todos los jugadores comparten el mismo mapa.
      // Modo global: PVP con 3 bots que simulan jugadores reales.
      setMode(mode) {
        this.mode = CONFIG.MODES.PVP;
        // Mantener 3 bots que simulan jugadores reales
        this.ensureBots(3);
      }

      // Iniciar una partida nueva (se llama cuando entra el primer jugador)
      startMatch(now) {
              // Si la sala no tiene bots, crear los 3 (antes de activar el match,
              // porque ensureBots no crea bots durante una partida activa)
              let botCount = 0;
              for (const [id, p] of this.players) {
                if (p.isBot) botCount++;
              }
              if (botCount === 0) {
                this.ensureBots(3);
              }
              this.match.active = true;
              this.match.ended = false;
              this.match.startTime = now;
              this.match.endTime = 0;
              this.match.deadPlayers = new Set();
                    this.match.exitedPlayers = new Set();
                    this.match.respawned = new Set();
                                  this.match.participants = new Map();
                                  this.match.winner = null;
                                  this.match.overEmitted = false;
                    // Revivir bots muertos de la ronda anterior (mismos nombres)
                    for (const [id, p] of this.players) {
                      if (p.isBot && (!p.alive || p.cells.length === 0)) {
                        this.respawnBot(p, now);
                      }
                    }
                  }

      // Terminar la partida actual (se llama cuando solo queda un jugador
      // o cuando se acaba el tiempo). La sala se vuelve a abrir.
      endMatch(now) {
        this.match.active = false;
        this.match.ended = true;
        this.match.endTime = now;
                // Hacer un snapshot final de todos los que participaron en la ronda
                // (incluye a los muertos y a los bots) ANTES de limpiarlos, para poder
                // mostrar la clasificación completa en la pantalla de victoria.
                this.trackParticipants();
                // Terminar la partida: la sala se vuelve a abrir
                      // Limpiar jugadores muertos (los que murieron comidos).
        // Los que salieron por puerta o ganaron (exited) se conservan
        // para que index.js pueda acreditarles el dinero recolectado.
              // Los bots muertos se conservan: reaparecen en la siguiente ronda.
                              // IMPORTANTE: no eliminar a un humano muerto que aún NO fue
                              // notificado (deathNotified=false): el loop de index.js debe
                              // enviarle el evento 'died' primero, o el jugador queda colgado.
                              for (const [id, p] of this.players) {
                                if (p.cells.length === 0 && !p.exited && !p.isBot && p.deathNotified) {
                                  this.players.delete(id);
                                }
                              }
              // Reiniciar el lobby: la sala se vuelve a abrir para la próxima ronda
              this.lobby.open = false;
              this.lobby.closed = false;
              this.lobby.startTime = 0;
            }

      // ¿Puede un jugador entrar a esta sala?
      // No puede si ya hay una partida en curso y el jugador murió en ella.
      // Tampoco si el lobby se cerró (3 min o 15 jugadores).
      // El cooldown de reentrada (2 min) es una VENTANA para volver a entrar
      // sin esperar: dentro de la ventana puede entrar, después ya no.
      canJoin(username) {
        // Límite de jugadores humanos
        if (this.countHumans() >= CONFIG.MAX_PLAYERS_PER_ROOM) return false;
              // Si la entrada está cerrada (lobby cerrado o partida en curso):
              // - Los jugadores NUEVOS (que no participan) SI pueden entrar si hay
              //   cupo libre, para que no queden bloqueados fuera de la sala.
              // - Solo se restringe a los que YA participaron (muertos/exited/respawned)
              //   o a invitados cuando la partida ya empezó.
              if (this.lobby.closed || this.match.active) {
                // Si salió voluntariamente por una puerta, NO puede volver
                // a entrar hasta que termine la ronda.
                if (username && this.match.exitedPlayers.has(username)) {
                  return false;
                }
                // Si el jugador murió en esta partida:
                // - Sin usuario (invitado) no puede volver a entrar.
                // - Con usuario puede reaparecer 1 vez (máx 1).
                if (username && this.match.deadPlayers.has(username)) {
                  if (this.match.respawned.has(username)) {
                    return false; // ya reapareció: no puede volver
                  }
                  this.match.deadPlayers.delete(username);
                  this.match.respawned.add(username); // registrar reaparición
                  return true;
                }
                // Invitados: solo pueden entrar si el lobby sigue abierto (aún no
                // cerró la entrada ni empezó la partida). Si ya está en curso,
                // un invitado nuevo no puede entrar a mitad de partida.
                if (!username && (this.lobby.closed || this.match.active)) {
                  return false;
                }
                // El resto (jugador nuevo o el que estaba dentro) puede entrar
                // mientras haya cupo libre.
                return true;
              }
              return true;
            }

      // ¿El jugador ya estaba en la partida actual?
      wasInMatch(username) {
        if (!username) return false;
        for (const p of this.players.values()) {
          if (!p.isBot && p.username === username) return true;
        }
        for (const p of this.disconnectedPlayers.values()) {
          if (!p.isBot && p.username === username) return true;
        }
        // Si salió recientemente (cooldown de reentrada activo), se considera
        // que estaba en la partida: puede volver a entrar durante la ventana
        if (this.getRejoinCooldown(username) > 0) return true;
        return false;
      }

      // Contar jugadores humanos (excluye bots)
      countHumans() {
        let count = 0;
        for (const p of this.players.values()) {
          if (!p.isBot) count++;
        }
        return count;
      }

      // Registrar que un jugador murió en la partida actual
      markPlayerDead(username) {
        if (username) this.match.deadPlayers.add(username);
      }

            // ¿El jugador ya reapareció en esta partida?
            hasRespawned(username) {
              if (!username) return false;
              return this.match && this.match.respawned && this.match.respawned.has(username);
            }

            // ¿El jugador salió voluntariamente por una puerta en esta partida?
            hasExited(username) {
              if (!username) return false;
              return this.match && this.match.exitedPlayers && this.match.exitedPlayers.has(username);
            }

      // Registrar que un jugador salió de la sala (cooldown de 2 min para volver)
      markPlayerLeft(username) {
        if (username) this.rejoinCooldowns.set(username, Date.now());
      }

      // ¿Cuánto falta (ms) para que el jugador pueda volver a entrar?
      // 0 = puede entrar ya
      getRejoinCooldown(username) {
        if (!username) return 0;
        const leftAt = this.rejoinCooldowns.get(username);
        if (!leftAt) return 0;
        const remaining = CONFIG.REJOIN_COOLDOWN - (Date.now() - leftAt);
        if (remaining <= 0) {
          this.rejoinCooldowns.delete(username);
          return 0;
        }
        return remaining;
      }

    // Sincronizar bots: mantener 3 bots que simulan jugadores reales.
    syncBots() {
          this.ensureBots(3);
        }

        // Asegurar que haya exactamente `count` bots en la sala.
        // Los bots simulan jugadores reales (nombres humanos, colores aleatorios).
                // IMPORTANTE: los bots son FIJOS por ronda. Si uno muere, NO se reemplaza
                // durante la partida. Solo se recrean al iniciar una ronda nueva.
                ensureBots(count) {
                  // Contar bots actuales (vivos o muertos, todos cuentan)
                  let botCount = 0;
                  for (const p of this.players.values()) {
                    if (p.isBot) botCount++;
                  }
                  // Eliminar bots de más (solo si hay más del máximo permitido)
                  if (botCount > count) {
                    let toRemove = botCount - count;
                    for (const [id, p] of this.players) {
                      if (p.isBot && toRemove > 0) {
                        this.players.delete(id);
                        toRemove--;
                      }
                    }
                  }
                  // Agregar bots faltantes SOLO si la sala está vacía de bots Y la
                  // partida no está en curso (inicio o entre rondas). Durante una
                  // partida, los bots muertos NO se reemplazan.
                  const matchActive = this.match && this.match.active;
                  if (botCount === 0 && !matchActive) {
                    const BOT_NAMES = ['Carlos', 'María', 'José', 'Ana', 'Luis', 'Pedro', 'Lucía', 'Miguel', 'Sofía', 'Diego'];
                    let added = 0;
                    for (let i = 0; i < count; i++) {
                      const p = this.randomPos();
                      const name = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)] + ' ' + randInt(1, 99);
                      const bot = new Bot('bot_' + Date.now() + '_' + i, name, randInt(0, CONFIG.SKINS.length - 1));
                      const mass = rand(CONFIG.BOT_MIN_MASS, CONFIG.BOT_MAX_MASS);
                      const cell = new Cell(bot, p.x, p.y, mass);
                      bot.cells.push(cell);
                      bot.lastMass = mass;
                      // El bot vale la entrada de la sala (ej. 500 BS en bs-500).
                      // Si el bot come a otros jugadores, acumula su dinero en moneyEarned.
                      bot.entryFee = this.entryFee || 0;
                      bot.moneyEarned = 0;
                      this.players.set(bot.id, bot);
                      added++;
                    }
                    if (added > 0) console.log('[BOTS] Asegurados', count, 'bots en la sala');
                  }
                }

  // ---------- Spawn ----------
  randomPos() {
    return {
      x: rand(CONFIG.WORLD_SIZE * 0.05, CONFIG.WORLD_SIZE * 0.95),
      y: rand(CONFIG.WORLD_SIZE * 0.05, CONFIG.WORLD_SIZE * 0.95)
    };
  }

  spawnFood() {
    for (let i = 0; i < CONFIG.FOOD_COUNT; i++) {
      const p = this.randomPos();
      const f = new Food(p.x, p.y);
      this.food.set(f.id, f);
    }
  }

  spawnPellets() {
    for (let i = 0; i < CONFIG.PELLET_COUNT; i++) {
      const p = this.randomPos();
      const pel = new Pellet(p.x, p.y);
      this.pellets.set(pel.id, pel);
    }
  }

  spawnViruses() {
    for (let i = 0; i < CONFIG.VIRUS_COUNT; i++) {
      const p = this.randomPos();
      const v = new Virus(p.x, p.y);
      this.viruses.set(v.id, v);
    }
  }

  spawnPowerUps() {
    for (let i = 0; i < CONFIG.POWERUP_COUNT; i++) {
      const p = this.randomPos();
      // Mitad misiles, mitad telarañas
      const kind = i % 2 === 0 ? 'splitter' : 'web';
      const pu = new PowerUp(p.x, p.y, kind);
      this.powerups.set(pu.id, pu);
    }
  }

  spawnBots() {
    for (let i = 0; i < CONFIG.BOT_COUNT; i++) {
      const p = this.randomPos();
      const bot = new Bot('bot' + i, 'Bot ' + (i + 1), randInt(0, CONFIG.SKINS.length - 1));
      const mass = rand(CONFIG.BOT_MIN_MASS, CONFIG.BOT_MAX_MASS);
      const cell = new Cell(bot, p.x, p.y, mass);
      bot.cells.push(cell);
      bot.lastMass = mass; // base para la primera evaluación de aprendizaje
      this.players.set(bot.id, bot);
    }
  }

  // ---------- Jugadores humanos ----------
    addPlayer(id, name, skinIndex, username, mode, entryFee) {
    const player = new Player(id, name, skinIndex);
      player.username = username || null; // usuario registrado (si inició sesión)
      player.mode = CONFIG.MODES.PVP; // todos juegan PVP en el mismo mapa
          player.entryFee = entryFee || 0; // saldo (BS o USDT) pagado al entrar a la sala
        // Aparecer cerca de otros jugadores humanos (o del centro) para que
        // los jugadores de distintos dispositivos se encuentren en el mismo mapa.
        const p = this.nearbySpawn();
        const cell = new Cell(player, p.x, p.y, CONFIG.START_MASS);
        player.cells.push(cell);
        this.players.set(id, player);
        return player;
      }

    // Posición de aparición: cerca de otro jugador humano existente, o del centro.
    nearbySpawn() {
      let anchor = null;
      for (const other of this.players.values()) {
        if (other.isBot) continue;
        if (other.cells.length === 0) continue;
        anchor = other.cells[0];
        break;
      }
      if (anchor) {
        // Dentro del radio de visión para que se vean de inmediato
        const ang = rand(0, Math.PI * 2);
        const dist = rand(200, 700);
        return {
          x: clamp(anchor.x + Math.cos(ang) * dist, 50, CONFIG.WORLD_SIZE - 50),
          y: clamp(anchor.y + Math.sin(ang) * dist, 50, CONFIG.WORLD_SIZE - 50)
        };
      }
      // Sin otros jugadores: aparecer cerca del centro
      const c = CONFIG.WORLD_SIZE / 2;
      return { x: rand(c - 300, c + 300), y: rand(c - 300, c + 300) };
    }

  removePlayer(id) {
    const player = this.players.get(id);
    if (player) {
      // Guardar al jugador desconectado para poder reanudar la partida
      // (se elimina tras 30s si no se reconecta)
      player.disconnectedAt = Date.now();
      this.disconnectedPlayers.set(id, player);
    }
    this.players.delete(id);
  }

  // Restaurar un jugador desconectado (reanudar partida)
  // oldId: id del socket original (con el que se guardó)
  // newId: id del socket nuevo (con el que se reconectó)
  resumePlayer(oldId, newId) {
    const player = this.disconnectedPlayers.get(oldId);
    if (!player) return null;
    if (Date.now() - player.disconnectedAt > 30000) {
      this.disconnectedPlayers.delete(oldId);
      return null; // expiró
    }
    if (player.cells.length === 0) {
      this.disconnectedPlayers.delete(oldId);
      return null; // murió mientras estaba desconectado
    }
    this.disconnectedPlayers.delete(oldId);
    // Actualizar al nuevo socket id para que el estado se envíe al socket correcto
    player.id = newId;
    this.players.set(newId, player);
    player.disconnectedAt = 0;
    return player;
  }

  // Limpiar jugadores desconectados expirados (llamado en update)
  cleanupDisconnected() {
    const now = Date.now();
    for (const [id, p] of this.disconnectedPlayers) {
      if (now - p.disconnectedAt > 30000) {
        this.disconnectedPlayers.delete(id);
      }
    }
  }

  // ---------- Comida ----------
  addFoodAt(x, y) {
    const f = new Food(x, y);
    this.food.set(f.id, f);
    return f;
  }

  // ---------- Bucle principal ----------
  update() {
    const now = Date.now();
    const dt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    this.tick++;

    // Limpiar jugadores desconectados expirados (30s)
    this.cleanupDisconnected();

        // Mantener siempre 3 bots que simulan jugadores reales
        this.ensureBots(3);

        // Zona segura: encoger el mapa y dañar a los que están fuera
        this.updateZone(now);

            // Puertas de salida: aparecen cada 3 minutos
            this.updateExits(now);

    // Reconstruir spatial hash de células
    this.cellHash.clear();
    for (const player of this.players.values()) {
      for (const cell of player.cells) {
        this.cellHash.insert(cell);
      }
    }
    this.foodHash.clear();
    for (const f of this.food.values()) this.foodHash.insert(f);
        // Los pellets también se insertan en foodHash para poder comerlos
        for (const p of this.pellets.values()) this.foodHash.insert(p);
        this.virusHash.clear();
        for (const v of this.viruses.values()) this.virusHash.insert(v);

    // IA de bots
    this.updateBots(now);

    // Mover células
    for (const player of this.players.values()) {
      this.movePlayer(player, now);
    }

        // Las células ya no son nuevas después del primer tick (pueden comer)
        for (const player of this.players.values()) {
          for (const cell of player.cells) {
            cell.isNew = false;
          }
        }

            // Mover pellets expulsados (tienen velocidad y se desaceleran)
        for (const pellet of this.pellets.values()) {
          if (pellet.vx || pellet.vy) {
            pellet.x += pellet.vx;
            pellet.y += pellet.vy;
            // Desacelerar gradualmente
            pellet.vx *= 0.9;
            pellet.vy *= 0.9;
            if (Math.abs(pellet.vx) < 0.1 && Math.abs(pellet.vy) < 0.1) {
              pellet.vx = 0;
              pellet.vy = 0;
            }
            // Mantener dentro del mundo
            pellet.x = clamp(pellet.x, pellet.radius, CONFIG.WORLD_SIZE - pellet.radius);
            pellet.y = clamp(pellet.y, pellet.radius, CONFIG.WORLD_SIZE - pellet.radius);
          }
        }

        // Colisiones: comer
        this.handleEating();

        // Mover proyectiles y comprobar impactos
        this.updateProjectiles();

        // Atraer células enganchadas por telarañas hacia su dueño
        this.updateWebs(now);

        // Comer power-ups
        this.handlePowerUps();

        // Actualizar centinelas (buscan power-ups y los llevan al jugador)
        this.updateSentinels(now);

    // Fusionar células del mismo jugador
    this.handleMerging(now);

    // Reponer comida
    this.refillFood();

    // Registrar la masa máxima de cada jugador para la clasificación final
        this.trackParticipants();

        // Limpiar jugadores muertos
        this.cleanupDead();
      }

      // Registrar la participación y la masa máxima de cada jugador en la ronda.
      // Se llama cada tick para capturar el pico de masa (incluye a los que mueren).
      trackParticipants() {
        if (!this.match || !this.match.active) return;
        for (const player of this.players.values()) {
          if (player.isBot && player.respawnCount > 1) continue; // solo la primera vida de cada bot
          let entry = this.match.participants.get(player.id);
          if (!entry) {
            entry = {
              id: player.id,
              name: player.name,
              username: player.username || null,
              isBot: !!player.isBot,
              entryFee: player.entryFee || 0,
              peakMass: 0,
              moneyEarned: player.moneyEarned || 0,
              exited: !!player.exited
            };
            this.match.participants.set(player.id, entry);
          }
          const mass = player.totalMass || 0;
          if (mass > entry.peakMass) entry.peakMass = mass;
          entry.moneyEarned = player.moneyEarned || 0;
          entry.exited = !!player.exited;
        }
      }

  // ---------- Zona segura (estilo Fortnite) ----------
  // La zona se encoge durante 10 minutos. Los jugadores fuera de la zona
  // reciben daño. Al terminar, la zona queda en un círculo pequeño.
  updateZone(now) {
    const z = this.zone;

    // Activar la zona cuando entra el primer jugador HUMANO
    // (los bots no cuentan: se necesita al menos 1 jugador real para iniciar)
    if (!z.active && this.countHumans() > 0) {
      // Abrir el lobby: ventana de 3 minutos para que entren jugadores
      if (!this.lobby.open && !this.lobby.closed) {
        this.lobby.open = true;
        this.lobby.startTime = now;
        this.lobby.closed = false;
      }
      // Si el lobby está abierto, esperar a que se cierre (3 min o 15 jugadores)
      if (this.lobby.open) {
        const humans = this.countHumans();
        const lobbyTimeUp = now - this.lobby.startTime >= this.lobby.duration;
        const lobbyFull = humans >= CONFIG.MAX_PLAYERS_PER_ROOM;
        // Solo iniciar si hay al menos 1 jugador humano en el lobby
        if ((lobbyTimeUp || lobbyFull) && humans > 0) {
          // Cerrar el lobby y empezar la partida
          this.lobby.open = false;
          this.lobby.closed = true;
          z.active = true;
          z.startTime = now;
          // Centro aleatorio de la zona final (dentro del mundo)
          const margin = 600;
          z.cx = rand(margin, CONFIG.WORLD_SIZE - margin);
          z.cy = rand(margin, CONFIG.WORLD_SIZE - margin);
          z.radius = z.startRadius;
          z.lastDamageTick = now;
          // Iniciar la partida
          this.startMatch(now);
          console.log('[LOBBY] Lobby cerrado, partida iniciada en sala. Jugadores:', humans);
        }
        return; // el lobby sigue abierto, no avanzar la zona
      }
    }
    if (!z.active) return;

        // Si la partida terminó (solo queda un jugador o se acabó el tiempo),
        // cerrar la zona y reiniciar para la próxima partida.
        if (this.match.ended) {
          z.active = false;
          z.startTime = 0;
          this.match.active = false;
          return;
        }

        // Si no hay jugadores humanos en la partida (solo bots), terminarla:
        // la ronda no puede continuar sin al menos 1 jugador real.
        if (this.countHumans() === 0) {
          this.endMatch(now);
          z.active = false;
          z.startTime = 0;
          return;
        }

        // Si se acabó el tiempo (10 min), terminar la partida
        if (now - z.startTime >= z.duration) {
          this.endMatch(now);
          z.active = false;
          z.startTime = 0;
          return;
        }

    // Progreso de la partida (0..1)
    const elapsed = now - z.startTime;
    const progress = clamp(elapsed / z.duration, 0, 1);

    // Radio actual: interpolar con curva suave (empieza lento, acelera al final)
    const t = progress * progress * (3 - 2 * progress); // smoothstep
    z.radius = z.startRadius + (z.endRadius - z.startRadius) * t;

    // Daño a jugadores fuera de la zona (cada 500ms)
    if (now - z.lastDamageTick >= 500) {
      z.lastDamageTick = now;
      const dmg = z.damagePerSec * 0.5; // daño por tick de 500ms
      for (const player of this.players.values()) {
        if (player.isBot) continue;
        for (const cell of player.cells) {
          const dx = cell.x - z.cx;
          const dy = cell.y - z.cy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > z.radius) {
            // Daño proporcional a la masa (las células grandes pierden más)
            cell.mass = Math.max(10, cell.mass - dmg * 0.5);
            cell.radius = massToRadius(cell.mass);
            // Si la célula muere, eliminarla
            if (cell.mass <= 10) {
              player.cells = player.cells.filter((c) => c !== cell);
            }
          }
        }
      }
    }
  }

              // ---------- Puertas de salida ----------
              // Aparecen aleatoriamente cada 3 minutos. Un jugador que toca una puerta
              // sale de la partida con el dinero recolectado.
              updateExits(now) {
                const ex = this.exits;

                // Activar cuando entra el primer jugador
                if (!ex.active && this.players.size > 0) {
                  ex.active = true;
                  ex.startTime = now;
                  ex.lastSpawn = now;
                }
                if (!ex.active) return;

                // Limpiar puertas expiradas
                ex.doors = ex.doors.filter((d) => d.expiresAt > now);

                // Aparecer nuevas puertas cada 3 minutos
                if (now - ex.lastSpawn >= ex.interval) {
                  ex.lastSpawn = now;
                  // 1-2 puertas en posiciones aleatorias dentro de la zona segura
                  const count = 1 + Math.floor(Math.random() * 2);
                  for (let i = 0; i < count; i++) {
                    // Posición dentro de la zona actual (con margen)
                    const ang = Math.random() * Math.PI * 2;
                    const dist = Math.random() * Math.max(100, this.zone.radius * 0.7);
                    ex.doors.push({
                      id: 'exit_' + now + '_' + i,
                      x: this.zone.cx + Math.cos(ang) * dist,
                      y: this.zone.cy + Math.sin(ang) * dist,
                      r: 40,
                      expiresAt: now + 60 * 1000 // dura 1 minuto
                    });
                  }
                }

                // Detectar jugadores que tocan una puerta → pedir confirmación
                                // antes de salir de la partida.
                                for (const player of this.players.values()) {
                                  if (player.isBot) continue;
                                  // Si ya está esperando confirmación, ignorar el contacto repetido
                                  if (player.pendingExit) continue;
                                                  // Enfriamiento de 20s tras cancelar la salida:
                                                  // no se puede pedir salir de nuevo hasta que pase.
                                                  if (player.exitCooldown && now < player.exitCooldown) continue;
                                                  for (const cell of player.cells) {
                                                    for (const door of ex.doors) {
                                                      const dx = cell.x - door.x;
                                                      const dy = cell.y - door.y;
                                                      if (Math.sqrt(dx * dx + dy * dy) < cell.radius + door.r) {
                                                        // No salir aún: marcar esperando confirmación.
                                                        // El dinero que ganaría = entrada + lo recolectado.
                                                        player.pendingExit = {
                                                          money: (player.entryFee || 0) + (player.moneyEarned || 0),
                                                          doorId: door.id
                                                        };
                                                        player.exitPrompted = false; // para emitir el prompt una vez
                                                        break;
                                                      }
                                                    }
                                                    if (player.cells.length === 0) break;
                                                  }
                                                }

                                // Si solo queda un jugador vivo (humano o bot), se acaba la partida:
                                // ese jugador gana (sale con todo el dinero recolectado).
                                                                let aliveTotal = 0;
                                let lastAlive = null;
                                for (const player of this.players.values()) {
                                                                  if (player.cells.length > 0) {
                                                                    aliveTotal++;
                                                                    lastAlive = player;
                                                                  }
                                                                }
                                                                if (aliveTotal === 1 && lastAlive) {
                                                                  // El último jugador gana la partida
                                                                  if (!lastAlive.isBot) {
                                                                    lastAlive.moneyEarned = (lastAlive.moneyEarned || 0) + (lastAlive.entryFee || 0);
                                                                                                                                    this.match.winner = lastAlive; // hay ganador humano: mostrar pantalla de victoria
                                                                                                                                    this.exitPlayer(lastAlive, null);
                                                                                                                                  }
                                                                                                                                  // Terminar la partida: la sala se vuelve a abrir
                                                                                                                                  this.endMatch(now);
                                                                                                                                } else if (aliveTotal === 0 && this.match.active) {
                                                                  // Todos murieron o salieron: terminar la partida
                                                                  this.endMatch(now);
                                                                }
                                                              }

                              // El jugador sale de la partida con el dinero recolectado
                              exitPlayer(player, door) {
                                // Marcar al jugador como salido (se elimina del mapa)
                                player.cells = [];
                                player.exited = true;
                                player.alive = false;
                                player.deathTime = Date.now();
                                player.exitTime = Date.now();
                                // Al salir por puerta, el jugador se lleva su entrada de vuelta
                                // + todo lo que recolectó comiendo a otros.
                                // (Al ganar, la entrada ya se sumó en el flujo de endMatch.)
                                if (door) {
                                  player.moneyEarned = (player.moneyEarned || 0) + (player.entryFee || 0);
                                }
                                                              // Marcar como muerto en la partida (no puede volver a entrar)
                                                              if (!player.isBot) this.markPlayerDead(player.username);
                                                                                                                            // Si salió voluntariamente por una puerta, NO puede volver a entrar
                                                                                                                            // hasta que termine la ronda (a diferencia de morir, que permite 1 reaparición).
                                                                                                                            if (!player.isBot && door && player.username) {
                                                                                                                              this.match.exitedPlayers.add(player.username);
                                                                                                                            }
                                                                                                                            // El dinero recolectado se acredita en el handler de socket (index.js)
                                                                                                                            // porque requiere acceso a Firestore.
                                                                                                                          }

                                                                                            // Confirmar la salida por puerta (el jugador aceptó salir)
                                                                                            confirmExit(player) {
                                                                                              if (!player || !player.pendingExit) return;
                                                                                              // Buscar la puerta por id
                                                                                              const door = this.exits.doors.find((d) => d.id === player.pendingExit.doorId) || null;
                                                                                              player.pendingExit = null;
                                                                                              player.exitPrompted = false;
                                                                                              player.exitCooldown = 0; // limpiar enfriamiento
                                                                                              this.exitPlayer(player, door);
                                                                                            }

                                                                                            // Cancelar la salida por puerta (el jugador rechazó salir)
                                                                                            cancelExit(player) {
                                                                                              if (!player) return;
                                                                                              player.pendingExit = null;
                                                                                              player.exitPrompted = false;
                                                                                              // Enfriamiento de 20s: no puede pedir salir de nuevo
                                                                                              player.exitCooldown = Date.now() + CONFIG.EXIT_COOLDOWN_MS;
                                                                                            }

                                                                            // ---------- Movimiento ----------
              movePlayer(player, now) {
                if (player.cells.length === 0) return;

    const center = player.center;
    const dx = player.targetX - center.x;
    const dy = player.targetY - center.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    for (const cell of player.cells) {
      // Velocidad según masa
          let speed = speedFromMass(cell.mass);

          // Turbo: multiplicar la velocidad x2 si está activo
          if (player.turboActive) {
            speed *= CONFIG.TURBO_MULTIPLIER;
          }

          let moveX = 0;
          let moveY = 0;

          if (dist > 1) {
            // Dirección hacia el objetivo
            const dirX = dx / dist;
            const dirY = dy / dist;
            moveX = dirX * speed;
            moveY = dirY * speed;
          }

      // Suavizado (inercia)
      cell.vx += (moveX - cell.vx) * 0.2;
      cell.vy += (moveY - cell.vy) * 0.2;

      cell.x += cell.vx;
      cell.y += cell.vy;

      // Mantener dentro del mundo (margen reducido para que la célula pueda
            // presionar contra la pared y deformarse visiblemente)
            cell.x = clamp(cell.x, cell.radius * 0.5, CONFIG.WORLD_SIZE - cell.radius * 0.5);
            cell.y = clamp(cell.y, cell.radius * 0.5, CONFIG.WORLD_SIZE - cell.radius * 0.5);
    }

          // Colisión entre células del mismo jugador: empujarlas para que no se
          // superpongan (como células físicas que se repelen).
          this.resolveCellCollisions(player);

          // Acciones de teclado
    if (player.spaceDown && now - player.lastSplit > CONFIG.SPLIT_COOLDOWN) {
      this.splitPlayer(player, now);
      player.spaceDown = false;
    }
    if (player.wDown && now - player.lastEject > CONFIG.EJECT_COOLDOWN) {
      this.ejectMass(player, now);
      player.wDown = false;
    }

        // Turbo: activar si se presionó la tecla y el cooldown terminó
        if (player.turboDown && now - player.lastTurbo > CONFIG.TURBO_COOLDOWN) {
          player.turboActive = true;
          player.turboEnd = now + CONFIG.TURBO_DURATION;
          player.lastTurbo = now;
          player.turboDown = false;
        }

        // Turbo: expirar cuando pasa la duración
        if (player.turboActive && now > player.turboEnd) {
          player.turboActive = false;
        }
      }

  // ---------- Colisión entre células del mismo jugador ----------
  // Empuja las células superpuestas para que no se atraviesen entre sí.
  // A medida que el enfriamiento de fusión avanza, permite más superposición
  // para que las células puedan juntarse y fusionarse.
  resolveCellCollisions(player) {
    const cells = player.cells;
    if (cells.length < 2) return;

    const now = Date.now();

    // Iterar varias veces para resolver superposiciones múltiples
    for (let iter = 0; iter < 5; iter++) {
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i];
          const b = cells[j];
          if (!a || !b) continue;

          // Progreso del enfriamiento de fusión (0 = recién dividido, 1 = listo)
          const progressA = clamp((now - a.splitTime) / CONFIG.MERGE_TIME, 0, 1);
          const progressB = clamp((now - b.splitTime) / CONFIG.MERGE_TIME, 0, 1);
          const progress = Math.min(progressA, progressB);

          // Mientras estén en enfriamiento: contacto exacto, SIN superposición.
          // Cuando el enfriamiento termina (progress = 1), no se separan para
          // que puedan fusionarse al tocarse.
          const minDist = (a.radius + b.radius) * (progress < 1 ? 1 : 0);

          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;

          if (dist < minDist) {
            // Empujar ambas células en direcciones opuestas
            const overlap = (minDist - dist) / 2;
            const nx = dx / dist;
            const ny = dy / dist;
            a.x -= nx * overlap;
            a.y -= ny * overlap;
            b.x += nx * overlap;
            b.y += ny * overlap;

            // Mantener dentro del mundo
            a.x = clamp(a.x, a.radius * 0.5, CONFIG.WORLD_SIZE - a.radius * 0.5);
            a.y = clamp(a.y, a.radius * 0.5, CONFIG.WORLD_SIZE - a.radius * 0.5);
            b.x = clamp(b.x, b.radius * 0.5, CONFIG.WORLD_SIZE - b.radius * 0.5);
            b.y = clamp(b.y, b.radius * 0.5, CONFIG.WORLD_SIZE - b.radius * 0.5);
          }
        }
      }
    }
  }

  // ---------- Dividir ----------
  splitPlayer(player, now) {
    const cells = player.cells;
    if (cells.length >= CONFIG.MAX_CELLS) return;

    const center = player.center;
    const dx = player.targetX - center.x;
    const dy = player.targetY - center.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    const newCells = [];
    for (const cell of cells) {
      if (cell.mass >= CONFIG.SPLIT_MASS) {
        const halfMass = cell.mass / 2;
        const oldRadius = cell.radius; // radio ANTES de dividir
        cell.mass = halfMass;
        cell.radius = massToRadius(halfMass);
        // La nueva célula nace FUERA de la original (radio original + radio nuevo)
        // para que no se superpongan al dividirse
        const spawnDist = oldRadius + cell.radius;
        const newCell = new Cell(player, cell.x + dirX * spawnDist, cell.y + dirY * spawnDist, halfMass);
        newCell.vx = dirX * CONFIG.SPLIT_SPEED;
        newCell.vy = dirY * CONFIG.SPLIT_SPEED;
        newCell.splitTime = now;
        cell.splitTime = now;
        newCells.push(newCell);
      }
    }
    cells.push(...newCells);
    // Separar inmediatamente las células recién divididas para que no se
    // superpongan ni siquiera un frame
    this.resolveCellCollisions(player);
    player.lastSplit = now;
  }

  // ---------- Expulsar masa ----------
  ejectMass(player, now) {
    const cells = player.cells;
    if (cells.length === 0) return;

    const center = player.center;
    const dx = player.targetX - center.x;
    const dy = player.targetY - center.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    // Expulsar de la célula más grande
    let biggest = cells[0];
    for (const c of cells) if (c.mass > biggest.mass) biggest = c;

    if (biggest.mass < CONFIG.EJECT_MASS + CONFIG.MIN_MASS) return;

    biggest.mass -= CONFIG.EJECT_MASS;
    biggest.radius = massToRadius(biggest.mass);

    const pellet = new Pellet(
      biggest.x + dirX * biggest.radius,
      biggest.y + dirY * biggest.radius
    );
    pellet.vx = dirX * CONFIG.EJECT_SPEED;
    pellet.vy = dirY * CONFIG.EJECT_SPEED;
    this.pellets.set(pellet.id, pellet);

    player.lastEject = now;
  }

  // ---------- Comer ----------
  handleEating() {
    // Iteramos sobre todas las células
        const allCells = [];
    for (const player of this.players.values()) {
      for (const cell of player.cells) allCells.push(cell);
    }

    // Comer comida
    for (const cell of allCells) {
      if (cell.isNew) continue;
      const nearby = this.foodHash.query(cell.x, cell.y, cell.radius * 2);
      for (const food of nearby) {
        if (!this.food.has(food.id)) continue;
        const d2 = dist2(cell.x, cell.y, food.x, food.y);
        const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR;
        if (d2 < eatDist * eatDist) {
                  cell.mass = capMass(cell.mass + food.mass);
          cell.radius = massToRadius(cell.mass);
          this.food.delete(food.id);
        }
      }
    }

    // Comer pellets
    for (const cell of allCells) {
      if (cell.isNew) continue;
      const nearby = this.foodHash.query(cell.x, cell.y, cell.radius * 2);
      for (const pellet of nearby) {
        if (!this.pellets.has(pellet.id)) continue;
        const d2 = dist2(cell.x, cell.y, pellet.x, pellet.y);
        const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR;
        if (d2 < eatDist * eatDist) {
                  cell.mass = capMass(cell.mass + pellet.mass);
          cell.radius = massToRadius(cell.mass);
          this.pellets.delete(pellet.id);
        }
      }
    }

        // Comer centinelas de otros jugadores
        // Al comer un centinela enemigo, se obtiene el power-up que lleva
        for (const cell of allCells) {
          if (cell.isNew) continue;
          for (const [sid, s] of this.sentinels) {
            if (s.owner === cell.owner) continue; // no comer a los propios
            const d2 = dist2(cell.x, cell.y, s.x, s.y);
            const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR + s.radius;
            if (d2 < eatDist * eatDist) {
              // Comer el centinela: dar el power-up que lleva al jugador
              if (s.carrying && s.carrying.kind === 'splitter') {
                cell.owner.splitterCount++;
              }
              // Eliminar el centinela
              this.sentinels.delete(sid);
                          // El dueño pierde su centinela: inicia el enfriamiento de 20s
                          if (s.owner) s.owner.sentinelCooldown = Date.now() + CONFIG.SENTINEL_COOLDOWN_MS;
                        }
          }
        }

    // Comer otras células
    for (const cell of allCells) {
      if (cell.isNew) continue;

      // Pasiva del misil teledirigido: al tocar a un enemigo con 5+ misiles,
      // se fija ese enemigo como objetivo de la marca de precisión.
      // Consulta SEPARADA con radio mayor: si la célula enemiga es más grande
      // que la propia, la distancia de contacto (r1+r2) excede cell.radius*2
      // y la consulta de comer no la detectaría.
      const owner = cell.owner;
      if (owner.splitterCount >= 5 && !owner.isBot) {
        const touchQuery = this.cellHash.query(cell.x, cell.y, cell.radius * 2 + 600);
        for (const other of touchQuery) {
          if (other === cell) continue;
          if (other.owner === cell.owner) continue; // no fijar a los propios
          if (!this.players.has(other.owner.id)) continue;
          if (other.isNew) continue;
          const touchDist = cell.radius + other.radius;
          if (dist2(cell.x, cell.y, other.x, other.y) < touchDist * touchDist) {
            // Solo fijar si el otro jugador sigue vivo (tiene células)
            if (other.owner.cells.length > 0) {
              owner.guidedTarget = { id: other.id, x: other.x, y: other.y, name: other.owner.name, ownerId: other.owner.id };
            }
          }
        }
      }

      const nearby = this.cellHash.query(cell.x, cell.y, cell.radius * 2);
      for (const other of nearby) {
        if (other === cell) continue;
        if (other.owner === cell.owner) continue; // no comer a los propios
        if (!this.players.has(other.owner.id)) continue;
        if (other.isNew) continue;

        // Solo puede comer si es suficientemente más grande
        if (cell.mass < other.mass * CONFIG.MIN_EAT_RATIO) continue;

        const d2 = dist2(cell.x, cell.y, other.x, other.y);
        const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR;
        if (d2 < eatDist * eatDist) {
          // Comer
                  cell.mass = capMass(cell.mass + other.mass);
          cell.radius = massToRadius(cell.mass);
          const victim = other.owner;
          const idx = victim.cells.indexOf(other);
          if (idx !== -1) victim.cells.splice(idx, 1);
          if (victim.cells.length === 0) {
            victim.alive = false;
            victim.deathTime = Date.now();
                      // Guardar quién lo comió (para transferir el saldo de la sala)
                      victim.killerId = cell.owner.id;
                      // Registrar para el aprendizaje de los bots
                      if (cell.owner.isBot) cell.owner.kills++;
                      if (victim.isBot) victim.deaths++;
                                // Marcar al jugador como muerto en la partida actual
                                // (no podrá volver a entrar hasta que termine la partida)
                                if (!victim.isBot) this.markPlayerDead(victim.username);
                              }
                  }
                }
              }

              // Comer virus (si es lo suficientemente grande, explota)
    for (const cell of allCells) {
      if (cell.isNew) continue;
      const nearby = this.virusHash.query(cell.x, cell.y, cell.radius * 2);
      for (const virus of nearby) {
        if (!this.viruses.has(virus.id)) continue;
        const d2 = dist2(cell.x, cell.y, virus.x, virus.y);
        const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR;
        if (d2 < eatDist * eatDist) {
          if (cell.mass > CONFIG.VIRUS_SPLIT_MASS) {
            // Explotar: dividir en varias células
            this.explodeCell(cell);
            this.viruses.delete(virus.id);
          } else {
            // Comer el virus (ganar masa)
                      cell.mass = capMass(cell.mass + virus.mass);
            cell.radius = massToRadius(cell.mass);
            this.viruses.delete(virus.id);
          }
        }
      }
    }
  }

  // Explotar una célula grande al comer un virus
  explodeCell(cell) {
    const owner = cell.owner;
      let count = Math.min(16, Math.floor(cell.mass / CONFIG.SPLIT_MASS));
      // Límite de células: no crear más del máximo permitido
      const maxNew = Math.max(0, CONFIG.MAX_CELLS - owner.cells.length);
      count = Math.min(count, maxNew);
      if (count < 2) {
        // No se puede dividir: simplemente reducir la masa (la célula sigue)
        cell.mass = Math.max(CONFIG.SPLIT_MASS / 2, cell.mass * 0.7);
        cell.radius = massToRadius(cell.mass);
        return;
      }
      const baseMass = cell.mass / count;
      const idx = owner.cells.indexOf(cell);
      if (idx !== -1) owner.cells.splice(idx, 1);

      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const newCell = new Cell(
          owner,
          cell.x + Math.cos(angle) * cell.radius,
          cell.y + Math.sin(angle) * cell.radius,
          baseMass
        );
        newCell.vx = Math.cos(angle) * CONFIG.SPLIT_SPEED;
        newCell.vy = Math.sin(angle) * CONFIG.SPLIT_SPEED;
        newCell.splitTime = Date.now();
        owner.cells.push(newCell);
      }
    }

  // ---------- Centinelas ----------
  // Crear un centinela para un jugador (busca power-ups y los lleva)
  addSentinel(player) {
      const now = Date.now();
      // Solo 1 centinela activo por jugador
      let count = 0;
      for (const s of this.sentinels.values()) {
        if (s.owner.id === player.id) count++;
      }
      if (count >= CONFIG.SENTINEL_MAX_PER_PLAYER) return null;
      // Verificar el enfriamiento: no se puede crear si aún está en cuenta regresiva
      if (now < player.sentinelCooldown) return null;
      const center = player.center;
      const s = new Sentinel(player, center.x + 50, center.y + 50);
      this.sentinels.set(s.id, s);
      return s;
    }

  // Actualizar todos los centinelas
  updateSentinels(now) {
    for (const [id, s] of this.sentinels) {
      // Si el dueño murió o se desconectó, eliminar el centinela
      if (!this.players.has(s.owner.id) || s.owner.cells.length === 0) {
        this.sentinels.delete(id);
        continue;
      }
      s.update(this, now);
    }
  }

  // ---------- Power-ups ----------
  // Comer un power-up otorga la habilidad correspondiente (un solo uso)
  handlePowerUps() {
    const now = Date.now();
    // Reaparecer power-ups comidos
    for (const pu of this.powerups.values()) {
      if (pu.respawnAt && now > pu.respawnAt) {
        const p = this.randomPos();
        pu.x = p.x;
        pu.y = p.y;
        pu.respawnAt = 0;
      }
    }

    const allCells = [];
    for (const player of this.players.values()) {
      for (const cell of player.cells) allCells.push(cell);
    }

    for (const cell of allCells) {
      if (cell.isNew) continue;
      for (const pu of this.powerups.values()) {
        if (pu.respawnAt) continue; // no está activo
        const d2 = dist2(cell.x, cell.y, pu.x, pu.y);
        const eatDist = cell.radius * CONFIG.EAT_DISTANCE_FACTOR + pu.radius;
        if (d2 < eatDist * eatDist) {
          const owner = cell.owner;
          if (pu.kind === 'splitter') {
            owner.splitterCount++; // cada power-up suma un misil
          } else if (pu.kind === 'web') {
            owner.webCount++; // cada power-up suma una telaraña
          }
          pu.respawnAt = now + CONFIG.POWERUP_RESPAWN_MS;
        }
      }
    }
  }

  // Disparar el proyectil divisor (si tiene el poder)
  fireProjectile(player, now) {
    if (player.splitterCount <= 0) return false;
    if (player.cells.length === 0) return false;

    const center = player.center;
    const dx = player.targetX - center.x;
    const dy = player.targetY - center.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    // Pasiva: con 5+ misiles se dispara un misil teledirigido (dorado)
    // que persigue al objetivo y al impactar lo divide en 5 partes.
    const guided = player.splitterCount >= 5;

    const proj = new Projectile(
      player,
      center.x + dirX * 30,
      center.y + dirY * 30,
      dirX,
      dirY,
      guided
    );
    this.projectiles.set(proj.id, proj);
    player.splitterCount--; // consume un misil
    player.lastProjectile = now;
    return true;
  }

  // Disparar una telaraña (si tiene el poder)
  fireWeb(player, now) {
    if (player.webCount <= 0) return false;
    if (player.cells.length === 0) return false;

    const center = player.center;
    const dx = player.targetX - center.x;
    const dy = player.targetY - center.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    const proj = new Projectile(
      player,
      center.x + dirX * 30,
      center.y + dirY * 30,
      dirX,
      dirY,
      false,
      'web'
    );
    this.projectiles.set(proj.id, proj);
    player.webCount--; // consume una telaraña
    player.lastWeb = now;
    return true;
  }

  // ---------- Proyectiles ----------
  updateProjectiles() {
    const now = Date.now();
    for (const proj of this.projectiles.values()) {
      // Misil teledirigido: persigue al objetivo fijado (guidedTarget)
      if (proj.guided) {
        let target = null;
        // Buscar el objetivo fijado por el jugador (si sigue existiendo)
        const gt = proj.owner.guidedTarget;
        if (gt) {
                // Si el objetivo es un centinela, seguirlo directamente
                if (gt.isSentinel) {
                  const s = this.sentinels.get(gt.id);
                  if (s) {
                    target = { x: s.x, y: s.y, r: s.radius, id: s.id, owner: s.owner };
                  }
                } else {
                  for (const other of this.players.values()) {
                    if (other === proj.owner) continue;
                    for (const cell of other.cells) {
                      if (cell.id === gt.id) {
                        target = cell;
                        break;
                      }
                    }
                    if (target) break;
                  }
                }
              }
        // Si no hay objetivo fijado, perseguir la célula enemiga más cercana
        if (!target) {
          let best = null;
          let bestD2 = Infinity;
          for (const other of this.players.values()) {
            if (other === proj.owner) continue;
            for (const cell of other.cells) {
              const d2 = dist2(proj.x, proj.y, cell.x, cell.y);
              if (d2 < bestD2) {
                bestD2 = d2;
                best = cell;
              }
            }
          }
          target = best;
        }
        if (target) {
          // Distancia al objetivo: controla el comportamiento del misil
          const dx = target.x - proj.x;
          const dy = target.y - proj.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;

          // Ángulo hacia el objetivo
          const targetAngle = Math.atan2(dy, dx);
          // Ángulo actual del misil
          const curAngle = Math.atan2(proj.vy, proj.vx);

          // Serpenteo irregular tipo misil real: dos ondas sinusoidales con
          // frecuencias distintas se superponen (movimiento errático visible).
          // La amplitud se desvanece al acercarse para dar en el blanco.
          const wobbleAmp = Math.min(0.5, d / 500) * 0.55; // radianes (máx ~0.27 = 15°)
          const wobbleFreq = 0.09 + (1 - Math.min(1, d / 600)) * 0.04;
          const wobbleFreq2 = 0.13 + (1 - Math.min(1, d / 700)) * 0.05;
          const wobble =
            Math.sin(now * wobbleFreq + proj.id.length * 7) * wobbleAmp +
            Math.sin(now * wobbleFreq2 + proj.id.length * 3) * wobbleAmp * 0.6;
          const desiredAngle = targetAngle + wobble;

          // Girar suavemente hacia el ángulo deseado (más lento lejos = curvas
          // amplias visibles; más rápido cerca = precisión final)
          const turn = Math.max(0.12, Math.min(0.5, 0.15 + (1 - d / 900) * 0.35));
          let diff = desiredAngle - curAngle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const newAngle = curAngle + diff * turn;

          proj.vx = Math.cos(newAngle) * CONFIG.PROJECTILE_SPEED;
          proj.vy = Math.sin(newAngle) * CONFIG.PROJECTILE_SPEED;
        }
      }

      proj.x += proj.vx;
      proj.y += proj.vy;
      proj.traveled += Math.sqrt(proj.vx * proj.vx + proj.vy * proj.vy);

      // Fuera del mundo o alcance máximo (el guiado tiene más alcance)
      const maxRange = proj.guided ? CONFIG.PROJECTILE_RANGE * 1.8 : CONFIG.PROJECTILE_RANGE;
      if (
        proj.x < 0 || proj.x > CONFIG.WORLD_SIZE ||
        proj.y < 0 || proj.y > CONFIG.WORLD_SIZE ||
        proj.traveled > maxRange
      ) {
        this.projectiles.delete(proj.id);
        continue;
      }

      // Impactar células (excepto las del dueño)
      const hitRadius = proj.guided ? proj.radius * 1.6 : proj.radius;
      const nearby = this.cellHash.query(proj.x, proj.y, hitRadius * 2);
      let hit = false;
      for (const cell of nearby) {
        if (cell.owner === proj.owner) continue;
        const d2 = dist2(proj.x, proj.y, cell.x, cell.y);
        // El guiado tiene un radio de impacto mayor (más fácil dar en el blanco)
        const hitDist = hitRadius + cell.radius * 0.5;
        if (d2 < hitDist * hitDist) {
          if (proj.kind === 'web') {
            // Telaraña: enganchar la célula al jugador por 3 segundos
            cell.web = {
              ownerId: proj.owner.id,
              until: now + CONFIG.WEB_DURATION,
              pullX: 0,
              pullY: 0
            };
          } else if (proj.guided) {
            // Teledirigido: divide en 5 partes
            this.splitCellByProjectile(cell, 5);
          } else {
            this.splitCellByProjectile(cell, 2);
          }
          hit = true;
          break;
        }
      }

            // Impactar centinelas de otros jugadores (los misiles los destruyen)
            if (!hit) {
              for (const [sid, s] of this.sentinels) {
                if (s.owner === proj.owner) continue; // no golpear a los propios
                const d2 = dist2(proj.x, proj.y, s.x, s.y);
                const hitDist = hitRadius + s.radius;
                if (d2 < hitDist * hitDist) {
                  // Destruir el centinela: el power-up que lleva cae al suelo
                  if (s.carrying) {
                    // Devolver el power-up al mapa (reaparece)
                    const pu = this.powerups.get(s.carrying.id);
                    if (pu) {
                      pu.x = s.x;
                      pu.y = s.y;
                      pu.respawnAt = 0;
                    }
                  }
                  // El dueño pierde su centinela: inicia el enfriamiento de 20s
                                    if (s.owner) s.owner.sentinelCooldown = Date.now() + CONFIG.SENTINEL_COOLDOWN_MS;
                                    this.sentinels.delete(sid);
                                    hit = true;
                                    break;
                                  }
                                }
                              }
            if (hit) this.projectiles.delete(proj.id);
    }
  }

  // ---------- Telarañas: atraer células enganchadas según masa relativa ----------
  updateWebs(now) {
    for (const player of this.players.values()) {
      if (player.cells.length === 0) continue;
      const center = player.center;
      for (const cell of player.cells) {
        if (!cell.web) continue;
        // Si expiró, soltar la célula
        if (now > cell.web.until) {
          cell.web = null;
          continue;
        }
        // Buscar al dueño de la telaraña
        const owner = this.players.get(cell.web.ownerId);
        if (!owner || owner.cells.length === 0) {
          cell.web = null;
          continue;
        }
        const ownerCenter = owner.center;
        const victim = cell.owner;
        const victimCenter = victim.center;

        // Masa relativa: si el dueño es más grande, la víctima viene hacia él.
        // Si la víctima es más grande, el dueño va hacia ella.
        const ownerMass = owner.totalMass;
        const victimMass = victim.totalMass;
        const ratio = ownerMass / Math.max(1, victimMass);

        // Dirección de atracción: de la víctima hacia el dueño
        const dx = ownerCenter.x - victimCenter.x;
        const dy = ownerCenter.y - victimCenter.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const dirX = dx / d;
        const dirY = dy / d;

        // Resistencia: si la víctima se mueve EN CONTRA de la atracción
        // (huye), la atracción se vuelve más lenta para dar oportunidad de escapar.
        let resistance = 1;
        const vdx = victim.targetX - victimCenter.x;
        const vdy = victim.targetY - victimCenter.y;
        const vd = Math.sqrt(vdx * vdx + vdy * vdy) || 1;
        if (vd > 1) {
          const vDirX = vdx / vd;
          const vDirY = vdy / vd;
          // Producto punto: negativo = se mueve en contra de la atracción
          const dot = vDirX * dirX + vDirY * dirY;
          if (dot < 0) {
            // Resistencia proporcional a cuánto se opone (hasta ~3x más lento)
            resistance = 1 + Math.abs(dot) * 2;
          }
        }

        // Velocidad de atracción según masa relativa:
        // - Dueño más grande (ratio > 1): atracción fuerte, la víctima viene
        // - Víctima más grande (ratio < 1): atracción débil, el dueño va hacia ella
        const pullFactor = CONFIG.WEB_PULL_SPEED * clamp(ratio, 0.3, 2) / resistance;

        if (ratio >= 1) {
          // El dueño es más grande: la víctima viene hacia el dueño
          const pull = Math.min(d, pullFactor * d);
          cell.x += dirX * pull;
          cell.y += dirY * pull;
          cell.web.pullX = dirX;
          cell.web.pullY = dirY;
        } else {
          // La víctima es más grande: el dueño va hacia la víctima
          const pull = Math.min(d, pullFactor * d);
          for (const oc of owner.cells) {
            const odx = victimCenter.x - oc.x;
            const ody = victimCenter.y - oc.y;
            const od = Math.sqrt(odx * odx + ody * ody) || 1;
            oc.x += (odx / od) * pull;
            oc.y += (ody / od) * pull;
          }
          cell.web.pullX = -dirX;
          cell.web.pullY = -dirY;
        }
      }
    }
  }

  // Dividir una célula golpeada por el proyectil en N partes
  splitCellByProjectile(cell, parts = 2) {
    const owner = cell.owner;
    if (cell.mass < CONFIG.PROJECTILE_SPLIT_MASS) return; // demasiado pequeña
      // Límite de células: no dividir si ya está al máximo (evita acumulación)
      if (owner.cells.length >= CONFIG.MAX_CELLS) return;

      const newMass = cell.mass / parts;
      cell.mass = newMass;
      cell.radius = massToRadius(newMass);

      // Direcciones uniformes alrededor de la célula
      for (let i = 1; i < parts; i++) {
        if (owner.cells.length >= CONFIG.MAX_CELLS) break;
        const angle = (i / parts) * Math.PI * 2 + Math.random() * 0.3;
        const newCell = new Cell(
          owner,
          cell.x + Math.cos(angle) * cell.radius,
          cell.y + Math.sin(angle) * cell.radius,
          newMass
        );
        newCell.vx = Math.cos(angle) * CONFIG.SPLIT_SPEED;
        newCell.vy = Math.sin(angle) * CONFIG.SPLIT_SPEED;
        newCell.splitTime = Date.now();
        owner.cells.push(newCell);
      }
      cell.splitTime = Date.now();
    }

  // ---------- Fusión ----------
  handleMerging(now) {
    for (const player of this.players.values()) {
      const cells = player.cells;
      if (cells.length < 2) continue;

      // Atracción automática: las células en enfriamiento se acercan entre sí
      // con fuerza creciente a medida que el cooldown disminuye.
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i];
          const b = cells[j];
          if (!a || !b) continue;

          // Progreso del enfriamiento (0 = recién dividido, 1 = listo)
          const progressA = clamp((now - a.splitTime) / CONFIG.MERGE_TIME, 0, 1);
          const progressB = clamp((now - b.splitTime) / CONFIG.MERGE_TIME, 0, 1);
          const progress = Math.min(progressA, progressB);

          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
          const nx = dx / dist;
          const ny = dy / dist;

          // Fuerza de atracción: crece con el progreso (0 al inicio, fuerte al final)
          const attract = progress * progress * 0.6; // aceleración suave y fuerte
          a.x += nx * attract;
          a.y += ny * attract;
          b.x -= nx * attract;
          b.y -= ny * attract;

          // Mantener dentro del mundo
          a.x = clamp(a.x, a.radius * 0.5, CONFIG.WORLD_SIZE - a.radius * 0.5);
          a.y = clamp(a.y, a.radius * 0.5, CONFIG.WORLD_SIZE - a.radius * 0.5);
          b.x = clamp(b.x, b.radius * 0.5, CONFIG.WORLD_SIZE - b.radius * 0.5);
          b.y = clamp(b.y, b.radius * 0.5, CONFIG.WORLD_SIZE - b.radius * 0.5);
        }
      }

      // Fusión real
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i];
          const b = cells[j];
          if (!a || !b) continue;
          // Solo pueden fusionarse si pasó el tiempo de enfriamiento.
          // (Sin restricción de velocidad: se fusionan al tocarse aunque se muevan)
          if (now - a.splitTime < CONFIG.MERGE_TIME) continue;
          if (now - b.splitTime < CONFIG.MERGE_TIME) continue;

          const d2 = dist2(a.x, a.y, b.x, b.y);
          // Fusionar al tocarse (dist < r1 + r2)
          const mergeDist = (a.radius + b.radius);
          if (d2 < mergeDist * mergeDist) {
                      a.mass = capMass(a.mass + b.mass);
            a.radius = massToRadius(a.mass);
            cells.splice(j, 1);
            j--;
          }
        }
      }
    }
  }

  // ---------- IA de bots ----------
  updateBots(now) {
    for (const player of this.players.values()) {
      if (!player.isBot) continue;

        // Aprendizaje periódico
        if (now > player.nextLearn) {
          player.nextLearn = now + CONFIG.BOT_LEARN_MS;
          player.learn(now);
      }

        if (player.cells.length === 0) continue;

        if (now > player.nextThink) {
          player.nextThink = now + CONFIG.BOT_UPDATE_MS;
          this.botThink(player, now);
        }
      }
    }

  botThink(bot, now) {
    const center = bot.center;
    const z = this.zone;

    // ---------- Prioridad 1: mantenerse dentro de la zona segura ----------
    // Si la zona está activa, los bots evitan la zona roja:
    // - Fuera de la zona: correr directo al centro (prioridad máxima)
    // - Cerca del borde: moverse hacia adentro antes de que la zona los alcance
    if (z && z.active) {
      const dx = center.x - z.cx;
      const dy = center.y - z.cy;
      const distToCenter = Math.sqrt(dx * dx + dy * dy);
      const margin = 120; // margen de seguridad desde el borde

      if (distToCenter > z.radius) {
        // FUERA de la zona: huir al centro de la zona
        const len = distToCenter || 1;
        bot.targetX = z.cx + (dx / len) * Math.min(200, distToCenter * 0.5);
        bot.targetY = z.cy + (dy / len) * Math.min(200, distToCenter * 0.5);
        // Usar turbo para salir rápido de la zona roja
        if (Math.random() < bot.turboUse * 0.8 && now - bot.lastTurbo > CONFIG.TURBO_COOLDOWN) {
          bot.turboDown = true;
        }
        return; // no hacer nada más hasta estar dentro
      }

      if (distToCenter > z.radius - margin) {
        // CERCA del borde: moverse hacia el centro de la zona
        const len = distToCenter || 1;
        bot.targetX = z.cx + (dx / len) * (distToCenter - margin * 1.5);
        bot.targetY = z.cy + (dy / len) * (distToCenter - margin * 1.5);
        return;
      }
    }

    let bestTarget = null;
    let bestScore = -Infinity;

    // Buscar comida cercana
    const nearbyFood = this.foodHash.query(center.x, center.y, 600);
    for (const f of nearbyFood) {
      if (!this.food.has(f.id)) continue;
      const d2 = dist2(center.x, center.y, f.x, f.y);
      const score = 1000 / (d2 + 1);
      if (score > bestScore) {
        bestScore = score;
        bestTarget = f;
      }
    }

    // Buscar células más pequeñas para comer
    const nearbyCells = this.cellHash.query(center.x, center.y, 700);
    for (const other of nearbyCells) {
      if (other.owner === bot) continue;
      if (other.mass * CONFIG.MIN_EAT_RATIO > bot.totalMass) continue; // demasiado grande
      const d2 = dist2(center.x, center.y, other.x, other.y);
      const score = (other.mass * 10) / (d2 + 1) * bot.aggression;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = other;
      }
    }

      // Huir de células más grandes (umbral según tolerancia al riesgo)
    let fleeX = 0;
    let fleeY = 0;
      let nearestThreat = Infinity;
      for (const other of nearbyCells) {
        if (other.owner === bot) continue;
        if (other.mass < bot.totalMass * CONFIG.MIN_EAT_RATIO) continue; // no peligro
        const d2 = dist2(center.x, center.y, other.x, other.y);
        if (d2 < 500 * 500) {
          const d = Math.sqrt(d2) || 1;
          fleeX += (center.x - other.x) / d;
          fleeY += (center.y - other.y) / d;
          if (d < nearestThreat) nearestThreat = d;
        }
      }

      // Decidir si huir según la tolerancia al riesgo
      // (mayor tolerancia = huir solo cuando la amenaza está muy cerca)
      const threatDistance = 500 * (1 - bot.riskTolerance * 0.6); // 200-500
      const shouldFlee = nearestThreat < threatDistance;

      if (shouldFlee) {
        // Huir
        const len = Math.sqrt(fleeX * fleeX + fleeY * fleeY) || 1;
        let tx = center.x + (fleeX / len) * 800;
        let ty = center.y + (fleeY / len) * 800;

        // Si la dirección de huida saca al bot de la zona segura,
        // mezclar con la dirección hacia el centro de la zona.
        if (z && z.active) {
          const zdx = z.cx - center.x;
          const zdy = z.cy - center.y;
          const zlen = Math.sqrt(zdx * zdx + zdy * zdy) || 1;
          const distToCenter = Math.sqrt((center.x - z.cx) ** 2 + (center.y - z.cy) ** 2);
          const destDist = Math.sqrt((tx - z.cx) ** 2 + (ty - z.cy) ** 2);
          if (destDist > z.radius) {
            // Peso de la zona: más fuerte cuanto más cerca del borde
            const zoneWeight = clamp((distToCenter - z.radius * 0.5) / (z.radius * 0.5), 0, 1);
            tx = center.x + ((fleeX / len) * (1 - zoneWeight) + (zdx / zlen) * zoneWeight) * 800;
            ty = center.y + ((fleeY / len) * (1 - zoneWeight) + (zdy / zlen) * zoneWeight) * 800;
          }
        }
        bot.targetX = tx;
        bot.targetY = ty;

        // Usar turbo para huir más rápido (si está disponible y el bot lo usa)
        if (Math.random() < bot.turboUse * 0.5 && now - bot.lastTurbo > CONFIG.TURBO_COOLDOWN) {
          bot.turboDown = true;
        }
      } else if (bestTarget) {
        // No perseguir presas que estén fuera de la zona segura
        if (z && z.active && bestTarget.owner !== bot) {
          const td = Math.sqrt((bestTarget.x - z.cx) ** 2 + (bestTarget.y - z.cy) ** 2);
          if (td > z.radius) {
            // La presa está fuera: moverse hacia el centro de la zona en su lugar
            const zdx = z.cx - center.x;
            const zdy = z.cy - center.y;
            const zlen = Math.sqrt(zdx * zdx + zdy * zdy) || 1;
            bot.targetX = center.x + (zdx / zlen) * 300;
            bot.targetY = center.y + (zdy / zlen) * 300;
            return;
          }
        }
        bot.targetX = bestTarget.x;
        bot.targetY = bestTarget.y;

        // Usar turbo para perseguir presas (más probable si es agresivo)
        if (Math.random() < bot.turboUse * 0.3 && now - bot.lastTurbo > CONFIG.TURBO_COOLDOWN) {
          bot.turboDown = true;
        }

        // Disparar proyectil divisor contra presas grandes (si tiene el poder)
        if (bot.splitterCount > 0 && bestTarget.owner !== bot && bestTarget.mass > 40) {
          if (Math.random() < bot.splitterUse * 0.4) {
            this.fireProjectile(bot, now);
          }
        }
      } else {
        // Deambular dentro de la zona segura
        if (z && z.active) {
          const ang = rand(0, Math.PI * 2);
          const r = rand(0, Math.max(50, z.radius * 0.6));
          bot.targetX = z.cx + Math.cos(ang) * r;
          bot.targetY = z.cy + Math.sin(ang) * r;
        } else {
          bot.targetX = center.x + rand(-300, 300);
          bot.targetY = center.y + rand(-300, 300);
        }
      }

      // Dividirse ocasionalmente (frecuencia adaptativa)
      if (Math.random() < bot.splitFrequency && bot.totalMass > CONFIG.SPLIT_MASS * 2) {
        bot.spaceDown = true;
      }
    }

  // ---------- Reponer comida ----------
  refillFood() {
    const missing = CONFIG.FOOD_COUNT - this.food.size;
    if (missing > 0) {
      for (let i = 0; i < missing; i++) {
        const p = this.randomPos();
        const f = new Food(p.x, p.y);
        this.food.set(f.id, f);
      }
    }
    const missingPellets = CONFIG.PELLET_COUNT - this.pellets.size;
    if (missingPellets > 0) {
      for (let i = 0; i < missingPellets; i++) {
        const p = this.randomPos();
        const pel = new Pellet(p.x, p.y);
        this.pellets.set(pel.id, pel);
      }
    }
    const missingViruses = CONFIG.VIRUS_COUNT - this.viruses.size;
    if (missingViruses > 0) {
      for (let i = 0; i < missingViruses; i++) {
        const p = this.randomPos();
        const v = new Virus(p.x, p.y);
        this.viruses.set(v.id, v);
      }
    }
  }

  // ---------- Limpieza ----------
  cleanupDead() {
      const now = Date.now();
      for (const [id, player] of this.players) {
        if (!player.alive && now - player.deathTime > CONFIG.BOT_RESPAWN_MS) {
            if (player.isBot) {
              // Los bots muertos NO reaparecen durante la partida.
              // Solo se reviven al inicio de la siguiente ronda (startMatch).
              // Se eliminan de la sala para que no ocupen espacio.
              this.players.delete(id);
            } else {
              // Los jugadores humanos muertos se eliminan (pueden volver a
              // entrar vía canJoin si no han reaparecido ya)
              this.players.delete(id);
            }
          }
        }
      }

  // Reaparecer un bot muerto (conserva sus parámetros aprendidos)
  respawnBot(bot, now) {
    const p = this.randomPos();
    const mass = rand(CONFIG.BOT_MIN_MASS, CONFIG.BOT_MAX_MASS);
    const cell = new Cell(bot, p.x, p.y, mass);
    bot.cells = [cell];
    bot.alive = true;
    bot.deathTime = 0;
    bot.targetX = p.x;
    bot.targetY = p.y;
    bot.splitterCount = 0;
    bot.turboActive = false;
    bot.lastMass = mass;
    bot.respawnCount++;
  }

  // ---------- Serialización para el cliente ----------
  // Devuelve el estado visible para un jugador concreto
  getStateFor(player) {
    const viewRadius = 1500;
    const center = player.center;

    const food = [];
    for (const f of this.food.values()) {
      if (dist2(f.x, f.y, center.x, center.y) < viewRadius * viewRadius) {
        food.push([f.x, f.y, f.color]);
      }
    }

    const pellets = [];
    for (const p of this.pellets.values()) {
      if (dist2(p.x, p.y, center.x, center.y) < viewRadius * viewRadius) {
        pellets.push([p.x, p.y]);
      }
    }

    const viruses = [];
    for (const v of this.viruses.values()) {
      if (dist2(v.x, v.y, center.x, center.y) < viewRadius * viewRadius) {
        viruses.push([v.x, v.y, v.radius]);
      }
    }

    const powerups = [];
    for (const pu of this.powerups.values()) {
      if (pu.respawnAt) continue; // no visible si está comido
      // Enviar todos: son pocos (16) y así el jugador los ve en el mapa
      powerups.push([pu.x, pu.y, pu.kind]);
    }

    // Centinelas: enviar TODOS (los de todos los jugadores) para que sean
        // visibles, atacables y comibles. Se incluye ownerId para distinguirlos.
        const sentinels = [];
        for (const s of this.sentinels.values()) {
          sentinels.push({
            id: s.id,
            x: s.x,
            y: s.y,
            carrying: s.carrying ? s.carrying.kind : null,
            state: s.state,
            ownerId: s.owner.id,
            isMine: s.owner.id === player.id
          });
        }

    const projectiles = [];
    for (const pr of this.projectiles.values()) {
      if (dist2(pr.x, pr.y, center.x, center.y) < viewRadius * viewRadius) {
        projectiles.push([pr.id, pr.x, pr.y, pr.vx, pr.vy, pr.color, pr.guided ? 1 : 0, pr.kind || 'splitter']);
      }
    }

    const cells = [];
    for (const other of this.players.values()) {
      for (const c of other.cells) {
        if (dist2(c.x, c.y, center.x, center.y) < viewRadius * viewRadius) {
          cells.push({
            id: c.id,
            x: c.x,
            y: c.y,
            r: c.radius,
            color: other.color,
            name: other.name,
            isPlayer: other.id === player.id,
            // Telaraña: si la célula está enganchada, enviar el dueño y el tiempo restante
            web: c.web ? { ownerId: c.web.ownerId, until: c.web.until, pullX: c.web.pullX, pullY: c.web.pullY } : null
          });
        }
      }
    }

    // Leaderboard
    const leaderboard = this.getLeaderboard();

    return {
      tick: this.tick,
      worldSize: CONFIG.WORLD_SIZE,
      // Zona segura (estilo Fortnite)
      zone: {
        active: this.zone.active,
        cx: this.zone.cx,
        cy: this.zone.cy,
        radius: this.zone.radius,
        startRadius: this.zone.startRadius,
        endRadius: this.zone.endRadius,
        duration: this.zone.duration,
        startTime: this.zone.startTime,
              // Tiempo restante en ms (calculado en el servidor para evitar
              // desincronización de reloj entre cliente y servidor)
              remaining: this.zone.active ? Math.max(0, this.zone.duration - (Date.now() - this.zone.startTime)) : 0,
              damagePerSec: this.zone.damagePerSec
            },
              // Puertas de salida (aparecen cada 3 minutos)
              exits: this.exits.doors.map((d) => ({ id: d.id, x: d.x, y: d.y, r: d.r, expiresAt: d.expiresAt })),
              food,
      pellets,
      viruses,
      powerups,
      projectiles,
      sentinels,
      cells,
      leaderboard,
      score: player.totalMass,
                moneyEarned: player.moneyEarned || 0,
                playerCells: player.cells.map((c) => c.id),
          // Estado del turbo para el HUD
          turboActive: player.turboActive,
          turboCooldown: Math.max(0, CONFIG.TURBO_COOLDOWN - (Date.now() - player.lastTurbo)),
          // Poder de proyectil divisor (acumulable)
          splitterCount: player.splitterCount,
          // Poder de telaraña (acumulable)
          webCount: player.webCount,
          // Pasiva: con 5+ misiles se dispara el teledirigido
          guidedReady: player.splitterCount >= 5,
          // Objetivo fijado por la marca de precisión (misil teledirigido)
          // Se limpia si el objetivo ya no existe (murió o fue comido)
          guidedTarget: this.getValidGuidedTarget(player),
          // Enfriamiento de fusión (merge) tras dividirse
                    mergeCooldown: this.getMergeCooldown(player),
                    // Enfriamiento del centinela (ms restantes hasta poder crear uno)
                    sentinelCooldown: Math.max(0, player.sentinelCooldown - Date.now())
                  };
      }

  // Validar que el objetivo del misil teledirigido siga vivo.
  // Si el jugador objetivo murió o fue comido, se limpia la marca.
  // También actualiza la posición del objetivo en cada tick para que la
  // marca siga al enemigo aunque se mueva (incluso fuera de la vista).
  getValidGuidedTarget(player) {
    const gt = player.guidedTarget;
    if (!gt) return null;
      // Si el objetivo es un centinela, validar que siga existiendo
      if (gt.isSentinel) {
        const s = this.sentinels.get(gt.id);
        if (!s) {
          player.guidedTarget = null;
          return null;
        }
        // Actualizar la posición del centinela objetivo
        gt.x = s.x;
        gt.y = s.y;
        return player.guidedTarget;
    }
      // Buscar si el jugador objetivo sigue existiendo en el juego
      const targetPlayer = this.players.get(gt.ownerId);
      if (!targetPlayer || targetPlayer.cells.length === 0) {
        player.guidedTarget = null;
        return null;
      }
      // Verificar que la célula específica siga viva y actualizar su posición
      const cell = targetPlayer.cells.find((c) => c.id === gt.id);
      if (!cell) {
        player.guidedTarget = null;
        return null;
      }
      // Actualizar la posición del objetivo (la marca sigue al enemigo)
      gt.x = cell.x;
      gt.y = cell.y;
      return player.guidedTarget;
    }

  // Tiempo restante (ms) hasta que las células del jugador puedan fusionarse
  getMergeCooldown(player) {
    const now = Date.now();
    let max = 0;
    for (const c of player.cells) {
      const remaining = CONFIG.MERGE_TIME - (now - c.splitTime);
      if (remaining > max) max = remaining;
    }
    return max;
  }

  getLeaderboard() {
    const list = [];
    for (const player of this.players.values()) {
      if (player.cells.length === 0) continue;
      list.push({ name: player.name, score: player.totalMass, isBot: player.isBot });
    }
    list.sort((a, b) => b.score - a.score);
    return list.slice(0, 10);
  }

    // Resultado final de la ronda (para la pantalla de victoria):
    // la clasificación completa de todos los que participaron, ordenada por
    // masa pico, con el dinero que cada uno llevó al final de la partida.
    // Devuelve null si no hay un ganador humano (p. ej. solo bots).
    getFinalResult() {
      if (!this.match || !this.match.winner) return null;
      const winner = this.match.winner;
      const winnerKey = winner.username || winner.id;
      const list = [];
      for (const entry of this.match.participants.values()) {
        const key = entry.username || entry.id;
        list.push({
          name: entry.name,
          username: entry.username,
          isBot: entry.isBot,
          score: Math.floor(entry.peakMass || 0),
          moneyEarned: entry.moneyEarned || 0,
          isWinner: key === winnerKey
        });
      }
      // El ganador siempre primero, el resto por masa pico
      list.sort((a, b) => {
        if (a.isWinner !== b.isWinner) return a.isWinner ? -1 : 1;
        return b.score - a.score;
      });
      return {
        winner: winner.username || winner.name,
        // El dinero que el ganador se lleva = su entrada + lo recolectado
        prize: Math.floor(winner.moneyEarned || 0),
        leaderboard: list
      };
    }
  }

module.exports = { Game, massToRadius, radiusToMass, speedFromMass, CONFIG };