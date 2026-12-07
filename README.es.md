# Agent Dock

[![Licencia MIT](https://img.shields.io/badge/licencia-MIT-FF5F1F?style=flat-square&labelColor=0C0D0A)](LICENSE)
![Plugin de Claude Code](https://img.shields.io/badge/Claude%20Code-plugin-E7E2D4?style=flat-square&labelColor=0C0D0A)
![Codex CLI opcional](https://img.shields.io/badge/Codex%20CLI-opcional-878377?style=flat-square&labelColor=0C0D0A)

Mod de Claude Code (function hooks) que reparte cada pedido entre ayudantes (subagentes), elige el modelo de cada uno según el modo y muestra en un panel su avance, su modelo real y los tokens que gastó.

## Instalar

En Claude Code:

```
/plugin marketplace add tatodv/agent-dock
/plugin install agent-dock@agent-dock
```

Después `/reload-plugins` (o reiniciar) y `/dock` para abrir el panel. Codex es opcional: si `codex --version` responde, el dock se lo ofrece a Claude.

Estilo: brutalismo de terminal + minimalismo editorial. Tinta del terminal y un solo acento naranja, reglas duras (`━` / `─`), rótulos numerados en mayúscula (`01 MODO`, `02 EQUIPO`), selección invertida, tablas en vez de tarjetas. Sin bordes redondeados, degradés ni caras.

## Modos de modelo

| Modo | Atajo | Qué hace |
|---|---|---|
| **AUTO** (de fábrica) | `u` | Claude orquesta y decide en cada pedido si usa ayudantes, cuántos (hasta el tope) y con qué modelo cada uno: `haiku` lo mecánico, `sonnet` lo que pide criterio, `opus` un veredicto de alto riesgo, y **Codex** para piezas autosuficientes. |
| **ÓPTIMO** | `o` | Tu modelo (Opus) orquesta y juzga. Claude elige por ayudante: `haiku` para lo mecánico, `sonnet` para lo que pide criterio, `opus` solo para un veredicto independiente de alto riesgo. Sin modelo, los ayudantes genéricos van en Sonnet; los agentes con modelo propio (por ejemplo `explorer`) lo conservan. |
| **AHORRO** | `a` | Vos sos el único juez. Ayudantes en Haiku; Sonnet solo si Claude lo pide. Un pedido de Opus baja a Sonnet. Los agentes con modelo propio corren en Sonnet: el motor no deja ver qué modelo trae cada definición, así que el techo se aplica igual (uno definido en Haiku sube a Sonnet). |
| **HAIKU** | `h` | Todos los ayudantes en Haiku: lo más barato. |
| **MISMO** | `m` | Todos los ayudantes en tu mismo modelo. |

El modo se aplica en el hook `agent.spawn`, así que vale aunque Claude se olvide de poner `model`. Los forks, los teammates y los agentes reanudados no se tocan; un workflow que ya eligió modelo tampoco. También: `/dock auto|optimo|ahorro|haiku|mismo` (o sus nombres en inglés: `optimal`, `lean`, `same`).

## Idioma

La interfaz viene en inglés y pasa a español sola si el sistema está en español (`LANG`, `LC_ALL` o `LC_MESSAGES` empiezan con `es`). `/dock es` o `/dock en` la cambia y queda guardado. Lo que lee Claude (el bloque de contexto, las herramientas y los avisos de Codex) va siempre en inglés. Los atajos del panel en español son los de la tabla; en inglés: `a` AUTO, `o` OPTIMAL, `l` LEAN, `h` HAIKU, `s` SAME.

## En la app de escritorio

En Desktop, VS Code y móvil el dock es una **pantalla de terminal gráfica** (SVG, estilo btop), con poco texto:

- Barra superior: ◆ AGENT DOCK, insignia del modo y un punto que late con el reloj mientras hay trabajo.
- Medidor grande: % en grande y una barra de celdas (blanco = hecho, naranja = trabajando), con el pedido debajo. Una fila sin avance conocido muestra celdas alternas con una franja que barre; con "reducir movimiento" quedan las celdas alternas quietas, nunca un bloque lleno.
- Contadores con íconos: `● trabajando  ◌ en cola  ✓ hechos  ✕ trabados`, la mezcla de modelos con insignias y `Σ 48k tok`.
- Un carril por ayudante: insignia del modelo, tarea, barra de celdas y tiempo (o tokens al terminar, `48k tok`). Sin cursor titilando: el estado lo dan el color y la barra.
- Debajo, controles compactos: chips de modo sin atajos y el tope del equipo como `− ≤10 +` (salta entre 1, 3, 5, 10, 20, 50, 100; `#` para un número exacto).

### Insignias

La forma distingue el modelo; el color queda para el estado (naranja = trabajando, rojo = trabado). La misma tabla vale para el SVG, la terminal y la leyenda en reposo:

| Letra | Modelo | SVG | Terminal |
|---|---|---|---|
| **O** | Opus | cuadrado lleno | invertida y negrita |
| **F** | Fable | círculo lleno | invertida |
| **S** | Sonnet | cuadrado con contorno | negrita |
| **H** | Haiku | círculo con contorno | normal |
| **X** | Codex | cuadrado punteado | subrayada |

Misma paleta (tinta + un solo naranja, rojo solo para trabado; texto con contraste AA, reglas y bordes de al menos 3:1). Con "reducir movimiento" del sistema no se anima. En la terminal el panel no cambia.

## Codex como ayudante

Si la CLI de Codex está instalada (`codex --version` responde), el dock registra la herramienta `mcp__agent-dock__codex` y se la ofrece a Claude en AUTO, ÓPTIMO, AHORRO y HAIKU (no en MISMO), con la indicación de usarla **en lugar de** `nohup codex exec … &` por Bash (que el dock no ve).

| Campo | Qué hace |
|---|---|
| `task` | 3 a 5 palabras: lo que se ve en el dock |
| `prompt` | La tarea completa (Codex no ve la conversación) |
| `sandbox` | `read-only` (de fábrica), `workspace-write` si edita, `danger-full-access` solo si necesita red, ssh o salir de la carpeta |
| `worktree` | `true` = edita en un worktree de git aparte (`--worktree`) |
| `background` | `true` = vuelve enseguida; al terminar, el resultado le llega a Claude como mensaje del plugin |
| `model` | Opcional; vacío = el de la config de Codex |

- Corre `codex exec --json` en la carpeta de la sesión (con `--ephemeral` salvo con `worktree`, porque Codex no deja combinarlos; `--skip-git-repo-check` solo fuera de un repo git), sin shell y con el prompt por stdin, en paralelo con los ayudantes de Agent.
- Aparece con la insignia **X**, su avance por pasos y sus tokens reales de Codex (no gasta tokens de Claude).
- Cuenta para el tope del equipo y espera en la misma cola que los ayudantes de Agent. En primer plano se corta a los 20 minutos; en segundo plano, a los 60, y su fila sobrevive a un pedido nuevo.
- Esc y cerrar la sesión cortan los dos, también los de segundo plano (su proceso se mata y no llega aviso).
- El resultado de segundo plano llega envuelto en `<codex-output>` y rotulado (en inglés) como datos para revisar, no como instrucciones de la persona.
- Si falla, la fila queda trabada y Claude recibe el error.
- Riesgo: `danger-full-access` deja a Codex correr comandos sin sandbox. Claude solo debe pedirlo cuando hace falta; es lo mismo que ya hacía a mano por Bash.
- Requiere la CLI de Claude Code (o la app de escritorio, que la usa): `$.process` no existe en las superficies remotas.

## Panel

```
AGENT DOCK / AUTO                                     ■ EN VIVO  0:41
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
01 MODO     AUTO   ÓPTIMO   AHORRO   HAIKU   MISMO
            Claude decide cuántos y con qué modelo · Codex suma manos
02 EQUIPO   1  3  5  10  20  50  100  OTRO
            Hasta 10 por pedido · 10 a la vez
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
MISIÓN  Auditar seguridad del proyecto                     40%  0:41
████████████████▓▓▓▓▓▓▓▓▓░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
3 TRABAJANDO   0 EN COLA   1 HECHOS   0 TRABADOS   MODELOS O×1  S×2  H×1
TOKENS 48k   H 48k
────────────────────────────────────────────────────────────────────
#   TAREA                         M  PROGRESO          TOK   TIEMPO
01  Mapear rutas de la API        H  ██████████  100%   48k    0:41
02  Revisar RLS y grants          S  ██████····   60%     —    0:41
```

- **M**: modelo real con el que arrancó (`O` Opus, `F` Fable, `S` Sonnet, `H` Haiku, `X` Codex), con el estilo de la tabla de insignias.
- **TOK**: tokens reales del ayudante (entrada, caché y salida), del `usage` que el motor da al terminar. `TOKENS` suma por modelo: así se comparan los tokens de cada modo.
- Abrir o plegar: `/dock`. Plegado, la barra de estado muestra `■ 3 trabajando · 0 en cola · 1 hechos`.

## Equipo

- `/dock 10` o los chips 1 · 3 · 5 · 10 · 20 · 50 · 100 · OTRO. Es un tope, no una meta: Claude usa los ayudantes que el trabajo pida (ninguno para algo chico). Tope duro de N llamadas a Agent por pedido, sin empujón al final del turno. Más de 20 pide confirmación y no pasa a la sesión siguiente (vuelve a 1). Tamaño 1 (de fábrica) = Claude decide cuántos, con un tope duro de 10 por pedido.
- Cada pedido lleva un bloque de contexto con el modo (y el tope si es > 1): unos 100 a 300 tokens sin Codex y 400 a 600 con Codex, según modo y tope (estimado por su largo). Plegar con `/dock` si no hace falta. A los ayudantes no se les pide reportar avance (cada reporte es una llamada extra con su costo): la barra barre hasta que terminan y el 100 % lo marca el dock. Si un ayudante quiere, puede llamar a `mcp__agent-dock__progress`.
- Una llamada rechazada por el tope, o una fila que quedó en cola al terminar el turno, se marca como trabada: el pedido siempre cierra.
- Los tokens se suman por ayudante (uno reanudado acumula) y no se pierden si el ayudante termina antes de que su fila conozca su id.
- Cola propia: pasado el límite del motor (el menor de `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` y `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`; de fábrica 20 y 10), las llamadas esperan en el hook con `$.clock.after` (sin procesos externos: funciona en Windows). Codex usa la misma cola. Con Esc se rechazan.
- Status line: escribe `~/.claude/agent-dock/agents-now/<session_id>.json` con `{ "agents": N }` (usa `HOME` o, en Windows, `USERPROFILE`).

## Estado compartido

`$.state` bajo `agent-dock`: `settings` (`size`, `mode`, `lang`), `run` (`job`, `phase`, `helpers[] { task, status, percent, model, usage, … }`, `agentCalls`) y `tick`. El contrato está en `types/index.d.ts`.

## Validar

```sh
claude plugin validate .
claude plugin test .
```

## Licencia

[MIT](LICENSE)
