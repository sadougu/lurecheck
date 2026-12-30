<div align="center">

# lurecheck

**¿Ese repositorio de GitHub, skill de agente o servidor MCP es realmente lo que dice ser?**

Comprueba de dónde viene el código *antes* de que tú o tu agente lo clonéis, ejecutéis o instaléis.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](../../LICENSE)

[English](../../README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español**

</div>

- **Frena también a tu agente.** Un hook para Claude Code, Cursor y Codex revisa los comandos de instalación antes de que se ejecuten.
- **Revisa lo que ya tienes instalado.** `lurecheck scan` comprueba los servidores MCP y las skills configurados en tu equipo.
- **Explica cada veredicto.** Verás qué señales han saltado, con qué pruebas y cuántos puntos suma cada una.
- **Gratis y sin recopilar datos.** Sin cuenta ni telemetría; solo necesitas Node.js 20 o posterior.

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure

lurecheck · sadougu/lurecheck-demo-lure
HIGH RISK — do not install   score 100/100
Score: decisive rule triggered (100/100) · thresholds: review ≥ 30, high ≥ 60

  ✖ README funnels you to a downloadable archive or executable  [+100 decisive]
  ! Presents itself as a skill / MCP server / agent plugin but installs from an archive  [+30]
  ! README coaches you past security warnings  [+24]
  ! Committed archive is named like known malware packages  [+20]
  ! Archives or executables are committed to the repository  [+15]
  ! README shows hand-typed install / rating badges  [+15]
  ! Recent activity is only README edits  [+10]
  ! Issues are turned off  [+8]
```

<sub>Salida abreviada: la real muestra además las pruebas debajo de cada línea. [`lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) es un repositorio de prueba inofensivo; su zip solo contiene texto.</sub>

## ¿Por qué lurecheck?

En julio de 2026, Island Security Research documentó [FakeGit](https://www.island.io/blog/agentbaiting-how-800-fake-ai-skills-and-mcp-servers-delivered-malware): unos 7.600 repositorios maliciosos en GitHub, más de 800 de ellos disfrazados de skills de agente o servidores MCP. Los archivos publicados en unos 200 de esos repositorios sumaban más de 14 millones de descargas. En las pruebas de Island, Claude Code, Gemini y ChatGPT llegaron a esos repositorios sin que nadie les diera un enlace.

Los escáneres de código suelen pasarlos por alto, porque el código fuente suele ser una copia de un proyecto real y el malware está en un zip enlazado desde el README. Lo que los delata es su **procedencia**:

- un historial de commits copiado de otro proyecto y publicado desde una cuenta sin relación
- un README cuyos enlaces llevan todos a un mismo archivo comprimido, a un servicio de alojamiento o a un comando ofuscado
- estrellas que llegan de golpe, sin forks ni issues que las acompañen
- nombres de usuario casi idénticos a los de autores conocidos, y paquetes de npm o PyPI que se atribuyen el repositorio de otro

> [!IMPORTANT]
> lurecheck analiza la procedencia. **No** busca malware en el código fuente, y «sin señales de engaño» no garantiza que algo sea seguro. Con código que no conozcas, úsalo junto a un escáner de código o un entorno aislado.

## Inicio rápido

```bash
# Un repositorio de GitHub
npx lurecheck check owner/repo

# El repositorio de un paquete de npm o PyPI
npx lurecheck check npm:some-mcp-server
npx lurecheck check pypi:some-mcp-server

# Todos los servidores MCP y skills configurados en este equipo
npx lurecheck scan
```

**Configura un token de GitHub.** Cada comprobación suele hacer entre 6 y 10 peticiones a GitHub, y sin token el límite es de 60 por hora. Si ya has ejecutado `gh auth login`, lurecheck usa ese token. Si no, define `GITHUB_TOKEN`; para repositorios públicos no necesita permisos especiales, y el límite sube a 5.000 por hora.

## Protege a tu agente de programación

### Claude Code

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

El plugin incluye el hook, cuatro [herramientas MCP](#servidor-mcp) y una skill que indica a Claude que compruebe el origen antes de recomendar algo. El hook también cubre `WebFetch`: cuando Claude abre la página de un repositorio sospechoso, recibe un aviso.

**Comprueba que funciona:** pide a Claude que ejecute `git clone https://github.com/sadougu/lurecheck-demo-lure`. El comando debería rechazarse, con los motivos a la vista.

### Cursor *(experimental)*

Añade esto a `~/.cursor/hooks.json`, o a `.cursor/hooks.json` dentro de un proyecto:

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [{ "command": "npx -y lurecheck hook --agent cursor", "timeout": 30 }]
  }
}
```

### Codex CLI *(experimental)*

Añade esto a `~/.codex/hooks.json`, o a `.codex/hooks.json` dentro de un proyecto de confianza:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "npx -y lurecheck hook --agent codex", "timeout": 30 }]
      }
    ]
  }
}
```

Después ejecuta `/hooks` en Codex y marca el nuevo hook como de confianza. Codex omite los hooks que no hayas revisado.

### Copilot CLI *(experimental)*

Guarda esto como `~/.copilot/hooks/lurecheck.json`, o como `.github/hooks/lurecheck.json` dentro de un proyecto:

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "bash": "npx -y lurecheck hook --agent copilot",
        "powershell": "npx -y lurecheck hook --agent copilot",
        "timeoutSec": 30
      }
    ]
  }
}
```

### Qué hace el hook

| Veredicto | Claude Code | Cursor | Codex CLI | Copilot CLI |
|---|---|---|---|---|
| `known-malicious` | Rechaza siempre | Rechaza siempre | Rechaza siempre | Rechaza siempre |
| `high` | Rechaza | Rechaza | Rechaza | Rechaza |
| `review` | Te pregunta | Te pregunta | Lo deja pasar¹ | Te pregunta |
| `incomplete` | Lo deja pasar con un aviso | Lo deja pasar con un aviso | Lo deja pasar, aviso en stderr | Lo deja pasar con un aviso |
| `no-lure-signals`, `not-found` | Sin mensajes | Sin mensajes | Sin mensajes | Sin mensajes |

¹ Los hooks de Codex pueden rechazar, pero no preguntar, así que decide la configuración de aprobación del propio Codex.

Para dejar pasar un objetivo `high` concreto, define `LURECHECK_ALLOW=owner/repo`. Para que te pregunte en lugar de bloquear, define `LURECHECK_HIGH_ACTION=ask` (Claude Code, Cursor y Copilot CLI). Ninguna de las dos opciones desbloquea un objetivo `known-malicious`.

Si un comando instala más de tres cosas, lurecheck comprueba las tres primeras y luego te pregunta, o lo rechaza en Codex. Si lurecheck falla o tarda más de 15 segundos, el comando se ejecuta: un fallo de la comprobación nunca bloquea tu trabajo. Lo que haya encontrado antes de agotarse el tiempo sigue contando.

### Comandos que revisa

| Origen | Comandos |
|---|---|
| **GitHub** | `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, `gh release download`, `curl` / `wget` / `iwr` / `irm` con URL de GitHub, `go install`, `cargo install --git`, `brew tap` |
| **npm** | `npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `npm create` / `npm init <nombre>`, instalaciones globales y referencias a GitHub como `npm i name@github:owner/repo` |
| **PyPI** | `uvx`, `uv tool install`, `uv run --with`, `pipx` e instalaciones de `git+https://github.com/…` con `pip` o `uv pip` |
| **Herramientas de agentes** | `claude mcp add`, `claude mcp add-json`, `claude plugin marketplace add`, `codex mcp add`, `gemini extensions install`, `npx skills add` |
| **Comandos anidados** | `sh -c`, `bash -lc`, `cmd /c`, `powershell -Command`, `eval`, `sudo` y `"$(…)"` |

**El hook no revisa:** las dependencias normales de un proyecto (`npm install <pkg>`, `pip install <pkg>`, `uv add`), que son tarea de un escáner de dependencias; herramientas muy conocidas como `prettier` o `pytest`; imágenes de contenedor; ni scripts de otros sitios (`curl https://example.com/install.sh | sh`). Los comandos que no instalan nada se omiten sin hacer ninguna petición de red.

Ejecuta `npx lurecheck parse "<comando>"` para previsualizar qué inspeccionaría el hook (añade `--all` para ver todos los objetivos, incluidas dependencias de proyecto y herramientas comunes).

### Servidor MCP

Para cualquier otro cliente MCP, o si quieres las herramientas sin el hook:

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

| Herramienta | Uso |
|---|---|
| `check_repo` | Comprueba un repositorio, una URL, `npm:<package>` o `pypi:<package>` |
| `check_install_command` | Comprueba hasta cinco orígenes que instalaría un comando |
| `rank_candidates` | Compara hasta ocho candidatos y pone primero el más fiable |
| `scan_local_config` | Comprueba los servidores MCP y las skills configurados en este equipo |

## Revisa lo que ya tienes instalado

```text
$ npx lurecheck scan --scope project

lurecheck scan · project
Scanned 2 source(s) · 3 target(s) (3 unique) · 3 skipped

/home/you/project/.mcp.json [Claude Code]
  • playwright (mcp: @playwright/mcp → microsoft/playwright-mcp) — NO LURE SIGNALS FOUND (score 0/100)
  • weather (mcp: sadougu/lurecheck-demo-lure) — HIGH RISK — do not install (score 100/100)
      ✖ README funnels you to a downloadable archive or executable
      ! Presents itself as a skill / MCP server / agent plugin but installs from an archive
      ! README coaches you past security warnings
  · db (mcp) — local-only (skipped)
  · box (mcp) — container image or unsupported launcher, which lurecheck cannot check (NOT checked)
  · remote (mcp) — non-GitHub remote URL (skipped)

/home/you/project/skills/pdf-tools [Project]
  • pdf-tools (skill: anthropics/skills) — NO LURE SIGNALS FOUND (score 0/100)
```

Si no indicas una ruta, `scan` busca en las ubicaciones habituales de estos agentes:

| Agent | Servidores MCP | Skills |
|---|:---:|:---:|
| Claude Code | ✓ | ✓ |
| Claude Desktop | ✓ | |
| Codex | ✓ | ✓ |
| Cursor | ✓ | ✓ |
| Gemini CLI | ✓ | ✓ |
| VS Code, VS Code Insiders | ✓ | |
| Windsurf | ✓ | ✓ |
| `.agents/skills` compartido | | ✓ |

Usa `--scope user` o `--scope project` para acotar la búsqueda, o indica archivos y carpetas: `lurecheck scan ./skills .mcp.json`.

En las skills, `scan` también lee el `SKILL.md` local, sin ninguna petición de red, y busca las mismas señales que en un README: comandos ofuscados, descargas de archivos comprimidos, enlaces a servicios de alojamiento de archivos y consejos para ignorar avisos de seguridad.

`scan` solo lee archivos. Nunca arranca un servidor MCP, y no muestra los valores de `env`, las cabeceras ni las credenciales incluidas en las URL.

## Cómo se decide el veredicto

1. **Comparar.** El repositorio se busca en listas públicas de repositorios maliciosos conocidos.
2. **Recopilar.** lurecheck lee en la API de GitHub el README, los commits, la lista de archivos, las publicaciones, las estrellas y el propietario, además de la ficha en npm, PyPI o el MCP Registry.
3. **Puntuar.** Cada señal de riesgo suma puntos y cada señal de confianza los resta. Basta una regla decisiva para llegar a `high`.
4. **Explicar.** El resultado muestra cada señal con sus pruebas y sus puntos.

| Veredicto | Cuándo | Código de salida |
|---|---|---:|
| `no-lure-signals` | Menos de 30 puntos | `0` |
| `review` | De 30 a 59 puntos | `2` |
| `high` | 60 puntos o más, o una regla decisiva | `3` |
| `known-malicious` | Aparece en un informe público de amenazas o en tu propia lista de bloqueo | `3` |
| `incomplete` | Algo no se pudo comprobar, por ejemplo por el límite de peticiones o la caída de un registro | `4` |
| `not-found`, `error` | El repositorio o paquete no existe, o el objetivo no es válido | `1` |

### Reglas decisivas

| Regla | Qué detecta |
|---|---|
| `IOC_KNOWN_MALICIOUS` | El repositorio está en una lista de maliciosos conocidos |
| `README_ARCHIVE_LURE` | La mayoría de los enlaces del README, o tres o más enlaces al mismo archivo, llevan a un comprimido o ejecutable |
| `OBFUSCATED_INSTALL_COMMAND` | El README pide ejecutar un script decodificado de base64 o un comando de PowerShell codificado |
| `CLONED_HISTORY_IMPERSONATION` | Comparte commits con un proyecto mucho más popular del mismo nombre sin ser un fork, y solo edita el README o añade un comprimido |

### Señales

<details>
<summary>Todas las señales que suman o restan puntos</summary>

| Categoría | Reglas que suman puntos |
|---|---|
| **Comprimidos y enlaces** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip`), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, acortadores de enlaces), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **Lo que dicen ser el paquete o el agente** | `NPM_REPOSITORY_MISMATCH`, `PYPI_REPOSITORY_MISMATCH` (el paquete se atribuye un repositorio que nunca lo menciona o, en npm, cuyo paquete tiene otro nombre), `AGENT_ARTIFACT_AS_BINARY` (una «skill» o un «servidor MCP» sin manifiesto que se instala desde un comprimido), `NEWLY_PUBLISHED_PACKAGE` (el paquete, o su última versión, se publicó hace menos de 48 horas) |
| **Historial e identidad** | `COPIED_HISTORY`, `LOOKALIKE_OWNER`, `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **Popularidad y persuasión** | `STAR_BURST_THEN_FLAT`, `STARS_WITHOUT_ENGAGEMENT`, `FAKE_METRIC_BADGES`, `BYPASS_WARNINGS_COACHING`, `PIRACY_BAIT`, `ISSUES_DISABLED` |

| Regla que resta puntos | Significado |
|---|---|
| `VERIFIED_ORGANIZATION` | Lo publica una organización de GitHub con dominio verificado |
| `OFFICIAL_MCP_REGISTRY` | Figura en el MCP Registry oficial; el dominio propio de un proveedor pesa más que `io.github.*` |
| `NPM_PROVENANCE` | El paquete de npm tiene una atestación de procedencia que nombra el repositorio que se atribuye (no se comprueba la firma) |
| `CI_BUILT_RELEASES` | Los archivos publicados los subió un sistema de CI; restan más si hay sumas de verificación o firmas |
| `ESTABLISHED_OWNER` | La cuenta tiene al menos tres años y 100 seguidores o más |
| `ORGANIC_ENGAGEMENT` | Hay gente que hace forks, lo sigue y abre issues |

La confianza nunca anula una regla decisiva. Tampoco cuenta cuando un paquete se atribuye un repositorio que no lo menciona, así que un paquete falso no puede aprovecharse de la reputación de un proyecto conocido.

</details>

## Referencia de la CLI

```text
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck parse [--hook|--all] "<comando>"    previsualiza objetivos del hook (por defecto --hook; --all para todos)
lurecheck hook [--agent claude|codex|cursor|copilot]  lee por stdin la entrada del hook de un agente
lurecheck mcp                                 ejecuta el servidor MCP por stdio
lurecheck update-ioc [--lang en|zh]           actualiza las listas de maliciosos conocidos
```

**Objetivos:** `owner/repo`, cualquier URL de GitHub, `github:owner/repo`, `npm:<package>`, `pypi:<package>`, la página de un paquete en npmjs.com o pypi.org, o el nombre de un paquete de npm.

`--no-ioc` desactiva las listas de maliciosos conocidos. La salida es JSON cuando se redirige o con `--json`. La CLI muestra los mensajes en inglés o chino. `--min-package-age-hours <horas>` cambia la antigüedad por debajo de la cual un paquete de npm o PyPI se considera nuevo; `0` desactiva esa señal.

| Variable de entorno | Por defecto | Uso |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN` | `gh auth token` | Token de GitHub; se usa el primero que se encuentre |
| `LURECHECK_ALLOW` | | Objetivos, separados por comas, que el hook deja pasar aunque sean `high` |
| `LURECHECK_HIGH_ACTION` | `deny` | Con `ask`, el hook pregunta por los objetivos `high` en lugar de rechazarlos |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | Tiempo máximo de una comprobación del hook, en milisegundos |
| `LURECHECK_MIN_PACKAGE_AGE_HOURS` | `48` | Los paquetes y versiones más recientes que esto se consideran nuevos, igual que `--min-package-age-hours`; `0` lo desactiva |
| `LURECHECK_IOC_FILE` | | Tu propia lista de bloqueo, con un `owner/repo` o una URL por línea |
| `LURECHECK_NO_IOC` | | `1` desactiva las listas de maliciosos conocidos, igual que `--no-ioc` |
| `LURECHECK_NO_GH` | | `1` evita que lurecheck pida un token a la CLI `gh` |
| `LURECHECK_LANG` | Idioma del sistema | `en` o `zh` |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | Dónde se guardan las respuestas; solo tú puedes leerlas |

## Origen de los datos y privacidad

lurecheck no tiene servidor propio ni recopila nada. Se conecta directamente desde tu equipo a estos servicios:

| Host | Qué se le pide |
|---|---|
| `api.github.com` | Datos públicos del repositorio y su propietario, con tu token de GitHub si lo hay |
| `registry.npmjs.org`, `pypi.org` | Metadatos del paquete que compruebas |
| `registry.modelcontextprotocol.io` | Si el proyecto figura en el MCP Registry oficial |
| `raw.githubusercontent.com` | La lista de maliciosos conocidos, que se actualiza a diario |

La lista son los [datos AgentBaiting de Island Security Research](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting). Se descarga en lugar de incluirse porque no tiene licencia, y la comparación se hace en tu equipo.

## Evaluación

En estas pruebas la lista de maliciosos conocidos estaba **desactivada**, así que miden solo las reglas. Cada una usó 200 repositorios de FakeGit que seguían en línea y 89 repositorios legítimos elegidos por ser difíciles: aplicaciones de escritorio que distribuyen `.exe` o `.zip`, extensiones de navegador, mods de juegos y réplicas con los issues desactivados. Son distintos de los repositorios con los que se ajustaron las reglas.

| Prueba | Engaños con `high` | Engaños con `high` o `review` | Repositorios legítimos marcados |
|---|---:|---:|---:|
| Versión 0.1.6, 27 de diciembre de 2026 | 93,5% | 99,5% | 0 / 89 |
| Primera prueba, reglas congeladas, 18 de noviembre de 2026 | 96,0% | 99,5% | 1 / 89 |

GitHub sigue eliminando estos repositorios, así que las dos pruebas no usaron los mismos 200 engaños. La única falsa alarma de la primera, `jellyfin-media-player`, enlazaba a sus propias compilaciones nocturnas; después se cambiaron las reglas para tenerlo en cuenta, así que solo la primera prueba es estrictamente independiente del ajuste. Las cifras se refieren a engaños del tipo FakeGit, no al malware en general.

Los resúmenes de todas las pruebas están en [`eval/summary/`](../../eval/summary).

<details>
<summary>Ejecuta tú la evaluación (necesita un token de GitHub y tarda una media hora)</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

## Limitaciones

- lurecheck reconoce engaños del tipo FakeGit. Un repositorio con *código fuente* malicioso, como una falsa prueba técnica, requiere un escáner de código.
- Un paquete de npm recibe `review` cuando nada en el repositorio que indica permite identificarlo, o cuando ese repositorio lo publica con otro nombre, como `@x/foo` en lugar de `foo`. Así se detectan suplantaciones, pero todavía puede marcarse algún paquete auténtico. En una comprobación de 218 paquetes reales de npm sin atestación de procedencia, el 27 de diciembre de 2026, 7 recibieron `review` y algunos de ellos son auténticos. Con los paquetes de PyPI la comprobación es más sencilla: solo se comparan el nombre, el README y las rutas de archivos del repositorio. La evaluación anterior cubre repositorios, no paquetes.
- Las reglas son públicas, así que un atacante puede esquivar algunas. Las organizaciones verificadas, las entradas en registros oficiales y la procedencia de compilación son mucho más difíciles de falsificar.
- Si el enlace de descarga solo aparece en un sitio web externo y no en el README, puede pasar inadvertido.
- El hook lee los comandos, no los ejecuta. No reconoce un comando que se construye en tiempo de ejecución, por ejemplo al decodificar base64.

¿Has visto una falsa alarma o un engaño que se ha colado? [Abre un issue](https://github.com/sadougu/lurecheck/issues) con el nombre del repositorio.

## Desarrollo

```bash
npm ci
npm test          # sin conexión, con respuestas de la API grabadas
npm run lint
npm run typecheck
npm run build     # empaqueta dist/ y lo copia en plugin/dist/
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

No incluyas `plugin/dist/` en los commits de un pull request: CI lo recompila y hace commit automáticamente en `main` tras el merge. [AGENTS.md](../../AGENTS.md) tiene la lista completa de comprobaciones. Para probar el plugin desde el código, ejecuta `claude --plugin-dir ./plugin`.

## Licencia

[MIT](../../LICENSE)
