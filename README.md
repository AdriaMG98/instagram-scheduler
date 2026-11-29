# instagram-scheduler — que tu agente programe publicaciones de Instagram

**Castellano** · [English](README.en.md)

> **Antes de nada:** necesitas **tu propia app de Meta, aprobada para publicar contenido**, y usar **solo la API
> oficial de Instagram (Graph API)**. Esta herramienta hace exactamente eso y nada más: ni automatiza el
> navegador, ni usa endpoints no oficiales, ni comparte app. Manejar la web de Instagram o de Facebook con un
> script o con el navegador de un agente puede acabar con la cuenta restringida. No lo hagas.

> El programa habla inglés: sus órdenes y sus mensajes están en inglés. Esta página los explica y las salidas
> de abajo salen tal cual las imprime `igs`.

## El problema

Quieres que tu agente (Claude Code, Codex u otro) coja un reel o un carrusel terminado y lo saque en Instagram a
su hora. Los atajos obvios son malos: que el agente vaya pulsando por la web de Instagram es frágil e incumple las
condiciones de Meta, y darle tu cuenta a un programador de terceros es un servicio más con tu token.

La Graph API oficial sí publica, pero no programa: la publicación sale cuando la llamas. Además tiene su propio
baile (crear un contenedor, subir el vídeo, esperar a que se procese, publicar) y un tope diario.

## La solución

`igs` es un paquete pequeño de Node sin dependencias: un cliente de la Graph API, una cola local en un fichero
JSON, una CLI y un servidor MCP para que el agente lo use directamente. **Todo lo que publicaría es un ensayo
(dry run) si no pasas `--publish`**; desde el agente hacen falta dos cerrojos: `IGS_MCP_ALLOW_PUBLISH=1` en la
configuración del servidor MCP y `"publish": true` en la llamada. `--publicar` vale igual que `--publish`.

| Orden | Qué hace |
|---|---|
| `igs schedule …` | Valida una publicación y la mete en la cola local para una fecha. No toca Instagram. |
| `igs list [--all]` | Enseña la cola: pendientes, en reintento y fallidas (`--all` añade publicadas y canceladas). |
| `igs cancel <id>` / `igs retry <id>` | Cancela una pendiente / vuelve a encolar una fallida. Solo local. |
| `igs run [--publish]` | Publica las que ya tocan. Sin `--publish` solo las lista. Pensada para cron. |
| `igs publish … [--publish]` | Publica una ahora. Sin `--publish` la valida y enseña las llamadas a la API que haría. |
| `igs check` | Solo lectura: nombre de la cuenta y tope de publicaciones en 24 h. Sirve para probar el token. |
| `igs status <id-contenedor>` | Solo lectura: estado de procesado de un contenedor. |
| `igs-mcp` | Lo mismo como herramientas MCP: `schedule_post`, `list_queue`, `cancel_post`, `run_queue`, `publish_now`, `check_account`. |

Tipos de publicación:

- **reel**: un `.mp4`/`.mov`, como fichero local (se sube con la API de subida reanudable) o como URL `https` pública. Portada opcional con `--cover <url https>`.
- **image**: una URL `https` pública de imagen.
- **carousel**: de 2 a 10 URL `https` públicas (imágenes, o vídeos `.mp4`/`.mov`).

Las imágenes tienen que estar en una URL `https` pública porque Instagram las descarga él mismo; la API no admite
subir imágenes. `igs` no aloja ficheros: usa tu propio almacenamiento o CDN.

## Cómo funciona

- `lib/graph.mjs` habla con la Graph API: crea el contenedor, sube el vídeo, consulta `status_code` cada 3 s hasta
  `FINISHED` (5 min como mucho), llama a `media_publish` y lee el enlace. Antes de publicar lee
  `content_publishing_limit` y para si el tope está gastado.
- Cada error lleva un código estable y si se puede reintentar: token caducado o inválido (código 190) y falta de
  permisos fallan a la primera; los 5xx, el 429 y los códigos transitorios de Meta se reintentan.
- `lib/queue.mjs` guarda la cola en un JSON (`~/.instagram-scheduler/queue.json`, o `IGS_QUEUE`), escrito de forma
  atómica y con un fichero de candado para que nunca se solapen dos pasadas.
- `igs run --publish` marca cada publicación como `publishing` y lo guarda **antes** de llamar a la API. Si una
  pasada muere a medias, la siguiente mira primero las publicaciones recientes de la cuenta con el mismo texto: si
  está, la da por publicada; si no, la reintenta. Una publicación cuyo texto ya está en la cuenta (desde 10 min
  antes de su hora) nunca sale dos veces.
- Los fallos transitorios se reintentan a los 1, 2, 5, 10 y 20 minutos; tras 5 intentos queda `failed` e
  `igs retry <id>` abre otra ronda.
- No hay nada en segundo plano: algo tiene que llamar a `igs run --publish` cada minuto más o menos (cron, un
  temporizador de systemd o tu agente). Ese es el «programador».

## Antes de empezar: la parte de Meta

Es lo que lleva tiempo y nadie puede hacerlo por ti:

1. Una **cuenta profesional** de Instagram (empresa o creador). Con los endpoints por defecto
   (`graph.facebook.com`, inicio de sesión de Facebook) tiene que estar vinculada a una página de Facebook en la
   que puedas hacer tareas de administrador. Si la página pide la autorización de publicación de páginas (PPA),
   no se puede publicar hasta completarla.
2. **Tu propia app** en el panel de desarrolladores de Meta, con el producto de la API de Instagram y estos permisos:
   - con el inicio de sesión de Facebook: `instagram_basic`, `instagram_content_publish`, `pages_show_list` y
     `pages_read_engagement` (y además `ads_management` y `ads_read` si tienes un rol de Business Manager en la
     página);
   - con el inicio de sesión de Instagram: `instagram_business_basic` e `instagram_business_content_publish`.

   Con el acceso estándar, el que viene por defecto, la app solo sirve para las personas con un rol en ella (tú,
   si es para tu cuenta). Para que la usen otras personas hace falta el **acceso avanzado**, que exige pasar la
   **revisión de la app (App Review)** y la verificación del negocio.
3. Un **token de larga duración** y el **id de tu cuenta de Instagram** (el número, no el @usuario). Los tokens de
   larga duración duran unos 60 días: `igs check` falla con el código 190 cuando toca renovarlo.

Si tu app usa el *inicio de sesión de Instagram* en vez del de Facebook, pon `IG_GRAPH_URL=https://graph.instagram.com`.
Lo anterior está contrastado el 30-nov-2026 con la documentación de Meta
([resumen](https://developers.facebook.com/docs/instagram-platform/overview/),
[publicar contenido](https://developers.facebook.com/docs/instagram-platform/content-publishing/),
[primeros pasos](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started)).
Meta cambia estos requisitos de vez en cuando; su documentación manda sobre este README.

Las pruebas y la demostración corren contra una API falsa en `127.0.0.1` (`demo/fake-graph.mjs`). Esta versión no
se ha ejecutado contra los servidores de Meta; el cliente sale del código de publicación de una herramienta privada.

## Instalación

Necesitas Node 18.19 o superior y git. Sin `npm install`: no hay dependencias.

```bash
cd ~ && git clone https://github.com/AdriaMG98/instagram-scheduler.git
mkdir -p ~/.local/bin
ln -s ~/instagram-scheduler/bin/igs.mjs ~/.local/bin/igs
ln -s ~/instagram-scheduler/bin/igs-mcp.mjs ~/.local/bin/igs-mcp
igs --version      # 1.0.0
```

Si `igs` no se encuentra, añade `~/.local/bin` a tu `PATH`.

Pon las credenciales en un fichero que solo puedas leer tú (es un secreto: fuera de cualquier repo):

```bash
mkdir -p ~/.instagram-scheduler && touch ~/.instagram-scheduler/env
chmod 600 ~/.instagram-scheduler/env
cat >> ~/.instagram-scheduler/env <<'END'
export IG_ACCESS_TOKEN='tu-token-de-larga-duracion'
export IG_USER_ID='id-de-tu-cuenta-de-instagram'
END
. ~/.instagram-scheduler/env && igs check
```

## Cómo se usa

### Desde la terminal

```bash
igs publish --type reel --media lanzamiento.mp4 --caption "Abrimos"      # ensayo
igs publish --type reel --media lanzamiento.mp4 --caption "Abrimos" --publish

igs schedule --type carousel \
  --media https://cdn.example.com/1.jpg --media https://cdn.example.com/2.jpg \
  --caption-file texto.txt --at 2026-12-05T18:30
igs list
```

Las fechas sin desfase se leen en la zona horaria de la máquina (`TZ`); `2026-12-05T18:30+01:00` es explícita.

### El programador: cron

```bash
crontab -e
# añade esta línea (una sola línea):
* * * * * . $HOME/.instagram-scheduler/env && $HOME/.local/bin/igs run --publish >> $HOME/.instagram-scheduler/run.log 2>&1
```

Si cron no encuentra `node`, pon su ruta completa (`command -v node`) delante del script:
`/usr/bin/node $HOME/instagram-scheduler/bin/igs.mjs run --publish`.

### Desde tu agente (MCP)

`igs-mcp` es un servidor MCP por stdio. Lee `IG_ACCESS_TOKEN`, `IG_USER_ID`, `IGS_QUEUE` e
`IGS_MCP_ALLOW_PUBLISH` de su entorno.

Claude Code:

```bash
claude mcp add instagram -e IG_ACCESS_TOKEN=... -e IG_USER_ID=... -- igs-mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.instagram]
command = "igs-mcp"
env = { IG_ACCESS_TOKEN = "...", IG_USER_ID = "..." }
```

Cualquier otro arnés: registra un servidor MCP por stdio con la orden `igs-mcp` (o `node /ruta/a/bin/igs-mcp.mjs`)
y esas dos variables. Esos ficheros de configuración llevan ahora tu token: no los subas a ningún repo.

`run_queue` y `publish_now` publican solo con **dos cerrojos**: el servidor arrancado con
`IGS_MCP_ALLOW_PUBLISH=1` (lo pones tú en su configuración, el agente no puede) y la llamada con
`"publish": true`. Sin la variable, todo es un ensayo aunque la llamada pida publicar, y la respuesta lo dice en
`publishRefused`. Las órdenes de arriba la dejan fuera a propósito: el agente solo programa y ensaya, y publica el
cron. Si quieres que el agente publique, añade `-e IGS_MCP_ALLOW_PUBLISH=1` (Claude Code) o
`IGS_MCP_ALLOW_PUBLISH = "1"` en `env` (Codex), y además esto al fichero de instrucciones de tu agente
(`CLAUDE.md`, `AGENTS.md`…).

> **Ojo:** el cerrojo cubre las herramientas MCP, no la CLI. La CLI no mira `IGS_MCP_ALLOW_PUBLISH`, así que un
> agente con acceso a shell puede ejecutar `igs run --publish` y publicar igualmente. Si le das shell, no dejes el
> token de Meta a su alcance o deniega esa orden en los permisos del agente.

El texto para el fichero de instrucciones:

```markdown
Instagram: usa las herramientas MCP `instagram`. Programa con `schedule_post`.
Llama a `publish_now` o `run_queue` con publish=true solo cuando yo te pida publicar;
si no, enséñame antes el ensayo.
```

## Demostración

Salida real de [`demo/demo.sh`](demo/demo.sh), que ejecuta `igs` contra la API falsa de `demo/fake-graph.mjs`
(puedes lanzarlo tú; los ids y las fechas cambiarán, y `<demo>` es la carpeta temporal que crea y borra). Las líneas que empiezan por `#` son del guion.

```text
$ igs --version
1.0.0

$ igs publish --type reel --media clip.mp4 --caption "New menu, out today #food"
DRY RUN: this reel is valid. With --publish these calls would be made:
  POST /{ig-user-id}/media media_type=REELS upload_type=resumable caption="New menu, out today #food"
  POST <upload>/{container}  (uploads <demo>/clip.mp4)
  GET  /{container}?fields=status_code  (every 3 s until FINISHED)
  POST /{ig-user-id}/media_publish creation_id={container}

$ igs schedule --type reel --media clip.mp4 --caption "Friday special" --at 2026-11-29T23:55:52Z
Scheduled bbb04762: reel for 2026-11-29 23:55 (2026-11-29T23:55:52.000Z).
Queue: <demo>/queue.json. Nothing is published until `igs run --publish` runs at or after that time.

$ igs list
bbb04762  2026-11-29 23:55  reel      queued      "Friday special"

$ igs run
DRY RUN: 1 post(s) due; with --publish they would go out now:
bbb04762  2026-11-29 23:55  reel      queued      "Friday special"

# from here on, the IG_* variables point to the fake API on 127.0.0.1

$ igs run --publish
published bbb04762 -> https://instagram.example/p/M1/
Done: 1 published, 0 to retry, 0 failed.

$ igs list --all
bbb04762  2026-11-29 23:55  reel      published   "Friday special"  https://instagram.example/p/M1/

$ igs check
Account: @demo_account (1000000000)
Publishing limit: 1/100 posts in the last 24 h

$ printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | igs-mcp | grep -o '"name":"[a-z_]*"'
"name":"schedule_post"
"name":"list_queue"
"name":"cancel_post"
"name":"run_queue"
"name":"publish_now"
"name":"check_account"
```

(El guion programa la publicación 3 segundos más tarde y espera, para que `igs run` la encuentre vencida.)

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `IG_ACCESS_TOKEN` | — | Token de larga duración. Solo hace falta para publicar o leer de la API. |
| `IG_USER_ID` | — | Id numérico de la cuenta profesional de Instagram. |
| `IG_GRAPH_VERSION` | `v24.0` | Versión de la Graph API. Según el [registro de versiones de Meta](https://developers.facebook.com/docs/graph-api/changelog/versions) vale hasta el 18-feb-2028; puedes poner una más nueva. |
| `IG_GRAPH_URL` | `https://graph.facebook.com` | `https://graph.instagram.com` para apps con inicio de sesión de Instagram. |
| `IG_UPLOAD_URL` | `https://rupload.facebook.com/ig-api-upload` | Endpoint de subida reanudable de vídeo. |
| `IGS_QUEUE` | `~/.instagram-scheduler/queue.json` | Fichero de la cola. |
| `IGS_MCP_ALLOW_PUBLISH` | — | Solo `igs-mcp`: con `1`, las llamadas con `"publish": true` publican de verdad. Sin ella, siempre ensayo. La CLI no la mira. |
| `TZ` | la del sistema | Zona horaria de las fechas escritas sin desfase y de `igs list`. |

## Pruebas

`npm test` (o `node --test test/*.test.mjs`) ejecuta 39 pruebas: la secuencia de llamadas de cada tipo, el tope de
publicación, los códigos de error, la cola (espera entre reintentos, rendirse, sin duplicados tras una caída,
cancelar, candado), la CLI y el servidor MCP (también que sin `IGS_MCP_ALLOW_PUBLISH=1` no publica). Usan la API falsa, y un guardia cargado en cada proceso de prueba
hace fallar cualquier petición a un servidor real.

## Comprobar la instalación

Sin red ni token, en una cola de usar y tirar:

```bash
igs --version
# 1.0.0
export IGS_QUEUE=$(mktemp -d)/queue.json
igs publish --type image --media https://example.com/a.jpg --caption Test
# DRY RUN: this image is valid. With --publish these calls would be made:
#   POST /{ig-user-id}/media image_url=https://example.com/a.jpg caption="Test"
#   ...
igs schedule --type image --media https://example.com/a.jpg \
  --caption Test --at 2099-01-01T10:00
# Scheduled <id>: image for 2099-01-01 10:00 (...)
igs run
# DRY RUN: no posts are due.
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | igs-mcp | grep -o '"name"' | wc -l
# 6
unset IGS_QUEUE
```

Con tu token cargado, `igs check` tiene que imprimir tu @usuario y el tope de publicación.

¿Prefieres que lo instale tu agente? En [adriamartinez.es](https://adriamartinez.es) hay una guía paso a paso para Claude Code, Codex y otros agentes (próximamente).

## Desinstalar

Quita la línea de cron y el servidor MCP de tu arnés, y después:

```bash
rm ~/.local/bin/igs ~/.local/bin/igs-mcp
rm -rf ~/instagram-scheduler ~/.instagram-scheduler
```

## Licencia

MIT. Ver [LICENSE](LICENSE). Hecho por Adrià Martínez.
