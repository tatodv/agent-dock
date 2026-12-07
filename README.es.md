# Agent Dock

Mod de Claude Code (function hooks) que reparte cada pedido entre ayudantes (subagentes), elige el modelo de cada uno según el modo y muestra en un panel su avance, su modelo real y los tokens que gastó.

Estilo: brutalismo de terminal + minimalismo editorial. Tinta del terminal y un solo acento naranja, reglas duras (`━` / `─`), rótulos numerados en mayúscula (`01 MODO`, `02 EQUIPO`), selección invertida, tablas en vez de tarjetas. Sin bordes redondeados, degradés ni caras.

## Modos de modelo

| Modo | Atajo | Qué hace |
|---|---|---|
| **AUTO** (de fábrica) | `u` | Claude orquesta y decide en cada pedido si usa ayudantes, cuántos (hasta el tope) y con qué modelo cada uno: `haiku` lo mecánico, `sonnet` lo que pide criterio, `opus` un veredicto de alto riesgo, y **Codex** para piezas autosuficientes. |
| **ÓPTIMO** | `o` | Tu modelo (Opus) orquesta y juzga. Claude elige por ayudante: `haiku` para lo mecánico, `sonnet` para lo que pide criterio, `opus` solo para un veredicto independiente de alto riesgo. Sin modelo, los ayudantes genéricos van en Sonnet; los agentes con modelo propio (por ejemplo `explorer`) lo conservan. |
| **AHORRO** | `a` | Vos sos el único juez. Ayudantes en Haiku; Sonnet solo si Claude lo pide. Un pedido de Opus baja a Sonnet. Los agentes con modelo propio corren en Sonnet: el motor no deja ver qué modelo trae cada definición, así que el techo se aplica igual (uno definido en Haiku sube a Sonnet). |
| **HAIKU** | `h` | Todos los ayudantes en Haiku: lo más barato. |
| **MISMO** | `m` | Todos los ayudantes en tu mismo modelo. |

El modo se aplica en el hook `agent.spawn`, así que vale aunque Claude se olvide de poner `model`. Los forks, los teammates y los agentes reanudados no se tocan; un workflow que ya eligió modelo tampoco. También: `/dock auto|optimo|ahorro|haiku|mismo`.

## En la app de escritorio

En Desktop, VS Code y móvil el dock es una **pantalla de terminal gráfica** (SVG, estilo btop), con poco texto:

- Barra superior: ◆ AGENT DOCK, insignia del modo y un punto que late con el reloj mientras hay trabajo.
- Medidor grande: % en grande y una barra de celdas (blanco = hecho, naranja = trabajando), con el pedido debajo.
- Contadores con íconos: `● trabajando  ◌ en cola  ✓ hechos  ✕ trabados`, la mezcla de modelos con insignias y `Σ tokens`.
- Un carril por ayudante: insignia del modelo (**O** naranja = Opus, **S** llena = Sonnet, **H** contorno = Haiku, **X** punteada = Codex), tarea, barra de celdas y tiempo (o tokens al terminar).
- Debajo, controles compactos: chips de modo sin atajos y el tope del equipo como `− ≤10 +` (salta entre 1, 3, 5, 10, 20, 50, 100; `#` para un número exacto).

Misma paleta (tinta + un solo naranja, rojo solo para trabado; contraste AA). Con "reducir movimiento" del sistema no se anima. En la terminal el panel no cambia.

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

- Corre `codex exec --json --ephemeral` en la carpeta de la sesión, sin shell y con el prompt por stdin, en paralelo con los ayudantes de Agent.
- Aparece con la insignia **X**, su avance por pasos y sus tokens reales de Codex (no gasta tokens de Claude).
- Cuenta para el tope del equipo. En primer plano se corta a los 20 minutos (Esc lo detiene); en segundo plano, a los 60, y su fila sobrevive a un pedido nuevo.
- Si falla, la fila queda trabada y Claude recibe el error.
- Riesgo: `danger-full-access` deja a Codex correr comandos sin sandbox. Claude solo debe pedirlo cuando hace falta; es lo mismo que ya hacía a mano por Bash.
- Requiere la CLI de Claude Code (o la app de escritorio, que la usa): `$.process` no existe en las superficies remotas.

## Panel

```
AGENT DOCK / ÓPTIMO                                   ■ EN VIVO  0:41
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
01 MODO     ÓPTIMO   AHORRO   HAIKU   MISMO
            Opus orquesta y juzga · Sonnet analiza · Haiku ejecuta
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

- **M**: modelo real con el que arrancó (`O` Opus, `S` Sonnet, `H` Haiku, `F` Fable).
- **TOK**: tokens reales del ayudante (entrada, caché y salida), del `usage` que el motor da al terminar. `TOKENS` suma por modelo: así se ve si el modo ahorra de verdad.
- Abrir o plegar: `/dock`. Plegado, la barra de estado muestra `■ 3 trabajando · 0 en cola · 1 hechos`.

## Equipo

- `/dock 10` o los chips 1 · 3 · 5 · 10 · 20 · 50 · 100 · OTRO. Es un tope, no una meta: Claude usa los ayudantes que el trabajo pida (ninguno para algo chico). Tope duro de N llamadas a Agent por pedido, sin empujón al final del turno. Más de 20 pide confirmación y no pasa a la sesión siguiente (vuelve a 1). Tamaño 1 = Claude decide cuántos.
- Cada pedido lleva un bloque corto de contexto con el modo (y el tope si es > 1). A los ayudantes no se les pide reportar avance (cada reporte es una llamada extra con su costo): la barra barre hasta que terminan y el 100 % lo marca el dock. Si un ayudante quiere, puede llamar a `mcp__agent-dock__progress`.
- Una llamada rechazada por el tope, o una fila que quedó en cola al terminar el turno, se marca como trabada: el pedido siempre cierra.
- Los tokens se suman por ayudante (uno reanudado acumula) y no se pierden si el ayudante termina antes de que su fila conozca su id.
- Cola propia: pasado el límite del motor (el menor de `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` y `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`; de fábrica 20 y 10), las llamadas esperan en el hook con `$.clock.after` (sin procesos externos: funciona en Windows). Con Esc se rechazan.
- Status line: escribe `~/.claude/agent-dock/agents-now/<session_id>.json` con `{ "agents": N }` (usa `HOME` o, en Windows, `USERPROFILE`).

## Estado compartido

`$.state` bajo `agent-dock`: `settings` (`size`, `mode`), `run` (`job`, `phase`, `helpers[] { task, status, percent, model, usage, … }`, `agentCalls`) y `tick`. El contrato está en `types/index.d.ts`.

## Validar

```sh
claude plugin validate ~/claude-mods/agent-dock
claude plugin test ~/claude-mods/agent-dock
```
