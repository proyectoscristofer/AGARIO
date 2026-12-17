// Configuración global del juego (compartida conceptualmente entre server y client)

const CONFIG = {
  // Servidor
  PORT: 3000,
  TICK_RATE: 30, // ticks por segundo del servidor (30 es suficiente y consume la mitad de CPU)
  TICK_MS: 1000 / 30,

  // Mundo
  WORLD_SIZE: 4000, // lado del mundo cuadrado (en unidades)
  FOOD_COUNT: 400, // menos comida = menos CPU
  VIRUS_COUNT: 20,
  PELLET_COUNT: 80,
  BOT_COUNT: 4, // menos bots = menos CPU
  POWERUP_COUNT: 10, // power-ups en el mapa

  // Lobby / sala
    MAX_PLAYERS_PER_ROOM: 12, // máximo de jugadores humanos por sala
  LOBBY_DURATION: 3 * 60 * 1000, // 3 minutos para entrar antes de cerrar la entrada
  REJOIN_COOLDOWN: 2 * 60 * 1000, // 2 minutos de espera para volver a entrar a la misma sala

    // Puerta de salida
    EXIT_COOLDOWN_MS: 20000, // enfriamiento (ms) para poder volver a usar la puerta tras cancelar

  // Power-ups
  POWERUP_RADIUS: 16,
  POWERUP_RESPAWN_MS: 15000, // reaparecer tras ser comido

    // Centinela
    SENTINEL_COOLDOWN_MS: 20000, // enfriamiento (ms) para crear/revivir un centinela
    SENTINEL_MAX_PER_PLAYER: 1, // solo 1 centinela activo por jugador

  // Proyectiles (poder de división)
  PROJECTILE_SPEED: 14, // velocidad del proyectil (px por tick)
  PROJECTILE_RADIUS: 10,
  PROJECTILE_RANGE: 900, // alcance máximo antes de desaparecer
  PROJECTILE_SPLIT_MASS: 36, // masa mínima de la célula golpeada para dividirse

  // Telaraña (poder de atracción)
  WEB_SPEED: 8, // velocidad del proyectil de telaraña (px por tick) - más lenta que el misil (14)
  WEB_RADIUS: 12,
  WEB_RANGE: 800, // alcance máximo
  WEB_DURATION: 3000, // duración del enganche (ms) = 3 segundos
  WEB_PULL_SPEED: 0.03, // atracción base por tick (se modula por masa relativa y resistencia)

  // Células
  START_MASS: 30,
  MIN_MASS: 10,
  MAX_MASS: 22500,
  MAX_CELLS: 16,
  BASE_SPEED: 12.0, // velocidad base (px por tick)
  SPEED_DECAY: 0.3, // exponente de reducción de velocidad con la masa
  EJECT_MASS: 13,
  EJECT_SPEED: 8,
  EJECT_COOLDOWN: 100, // ms
  SPLIT_MASS: 36, // masa mínima para poder dividirse
  SPLIT_SPEED: 8,
  SPLIT_COOLDOWN: 500, // ms
  MERGE_TIME: 10000, // ms para que dos células puedan fusionarse
  MERGE_SPEED: 0.4, // velocidad máxima para poder fusionarse

    // Turbo (poder especial)
    TURBO_MULTIPLIER: 2, // multiplicador de velocidad
    TURBO_DURATION: 3000, // duración del turbo en ms
    TURBO_COOLDOWN: 10000, // enfriamiento en ms (10 segundos)

  // Comida
  FOOD_MASS: 1,
  FOOD_RADIUS: 4,
  PELLET_MASS: 5,
  PELLET_RADIUS: 8,

  // Virus
  VIRUS_MASS: 100,
  VIRUS_RADIUS: 30,
  VIRUS_SPLIT_MASS: 125, // masa que dispara el virus
  VIRUS_MAX_EAT: 7, // cuántas veces puede ser comido antes de explotar

  // Bot
  BOT_MIN_MASS: 20,
  BOT_MAX_MASS: 400,
  BOT_UPDATE_MS: 200, // cada cuánto el bot recalcula su objetivo
  BOT_LEARN_MS: 10000, // cada cuánto el bot evalúa su desempeño y aprende
  BOT_LEARN_RATE: 0.15, // qué tan rápido se ajustan los parámetros (0-1)
  BOT_MEMORY: 5, // cuántas evaluaciones recuerda para suavizar el aprendizaje
  BOT_RESPAWN_MS: 3000, // tiempo para reaparecer tras morir

    // Modos de juego
    MODES: {
      PVP: 'pvp',       // solo jugadores humanos, se comen entre sí
      PRACTICE: 'practice' // contra bots
    },

  // Física
  EAT_DISTANCE_FACTOR: 0.6, // fracción del radio del depredador para comer
  MIN_EAT_RATIO: 1.25, // ratio de masa mínimo para poder comer a otro

  // Skins (colores / patrones)
  SKINS: [
    { name: 'Clásico', color: '#ff6b6b' },
    { name: 'Azul', color: '#4dabf7' },
    { name: 'Verde', color: '#51cf66' },
    { name: 'Amarillo', color: '#ffd43b' },
    { name: 'Morado', color: '#b197fc' },
    { name: 'Rosa', color: '#f783ac' },
    { name: 'Naranja', color: '#ff922b' },
    { name: 'Cian', color: '#22b8cf' },
    { name: 'Lima', color: '#a9e34b' },
    { name: 'Gris', color: '#adb5bd' }
  ]
};

module.exports = CONFIG;