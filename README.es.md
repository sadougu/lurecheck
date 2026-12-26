<div align="center">

# lurecheck

**¿Ese repositorio de GitHub, agent skill o servidor MCP es realmente lo que afirma ser?**

Verifica su procedencia *antes* de que tú o tu agente de programación lo clonen, ejecuten o instalen.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español**

</div>

---

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure

lurecheck · sadougu/lurecheck-demo-lure
HIGH RISK — do not install   score 100/100

  ✖ README funnels you to a downloadable archive or executable
    3 of 4 links point to the same file (…/assets/demo-mcp-v1.2-beta.1.zip).
  ! Presents itself as a skill / MCP server / agent plugin but installs from an archive
  ! README coaches you past security warnings
  ! Committed archive is named like known malware packages
  ! Archives or executables are committed to the repository
  ! README shows hand-typed install / rating badges
  ! Recent activity is only README edits
  ! Issues are turned off
```

> [!TIP]
> [`sadougu/lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) es un repositorio de prueba inofensivo mantenido para probar `lurecheck` de forma segura (su archivo zip solo contiene texto plano).

## Contenido

- [¿Por qué lurecheck?](#por-qué-lurecheck)
- [Inicio rápido](#inicio-rápido)
- [Integración con agentes](#integración-con-agentes)
- [Referencia CLI](#referencia-cli)
- [Reglas de detección](#reglas-de-detección)
- [Privacidad, red y datos](#privacidad-red-y-datos)
- [Evaluación](#evaluación)
- [Limitaciones](#limitaciones)
- [Desarrollo](#desarrollo)
- [Licencia](#licencia)

---

## ¿Por qué lurecheck?

En julio de 2026, Island Security documentó **FakeGit / AgentBaiting**: unos 7.600 repositorios falsos en GitHub —más de 800 haciéndose pasar por agent skills y servidores MCP— con más de 14 millones de descargas. Al preguntar por algo como *"un servidor MCP gratuito de Walmart"*, Claude Code, Gemini y ChatGPT recomendaron alguno de ellos.

Los escáneres de código tradicionales suelen fallar con estos señuelos porque el código fuente es una copia literal de un proyecto legítimo y la carga maliciosa se oculta en un archivo comprimido enlazado desde el README. Lo que los delata es su **procedencia**:

- Historial de commits copiado y republicado bajo otra cuenta sin ser un fork de GitHub
- READMEs que redirigen casi todos los enlaces a un único archivo comprimido, un servicio externo de descargas o un comando ofuscado
- Picos repentinos de estrellas compradas sin forks ni actividad orgánica
- Nombres de propietario casi idénticos a proyectos populares o enlaces `repository` suplantados en npm

> [!NOTE]
> `lurecheck` analiza **procedencia y señales de señuelo**; **no** escanea el código fuente. Combínalo con un escáner de contenido o un sandbox para código desconocido.

---

## Inicio rápido

Requiere **Node.js 20+**. Sin dependencias en tiempo de ejecución, sin cuenta y sin telemetría.

```bash
# Analizar un repositorio de GitHub
npx lurecheck check owner/repo

# Analizar el repositorio detrás de un paquete npm
npx lurecheck check npm:some-mcp-server

# Probar con el señuelo de demostración inofensivo
npx lurecheck check sadougu/lurecheck-demo-lure
```

### Cuota de la API de GitHub (recomendado)

Cada comprobación realiza entre **6 y 10 peticiones** y almacena las respuestas en caché local. Un token de GitHub es opcional, pero amplía el límite de **60 a 5.000 peticiones/hora**:

- `lurecheck` detecta automáticamente `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN` o `gh auth token` (tras `gh auth login`).

---

## Integración con agentes

### Plugin de Claude Code

Instala un hook `PreToolUse`, cuatro herramientas MCP (`check_repo`, `check_install_command`, `rank_candidates`, `scan_local_config`) y una skill que indica a Claude verificar fuentes antes de recomendarlas o instalarlas.

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

O pruébalo desde una copia local:

```bash
claude --plugin-dir ./plugin
```

El hook inspecciona automáticamente `git clone`, `gh repo clone`, `npx`/`bunx`/`pnpm dlx`, instalaciones globales de `npm`/`pnpm`/`yarn`/`bun`, instalaciones npm directas desde GitHub (`npm install github:owner/repo`), herramientas de PyPI (`uvx`, `uv tool`, `pipx`), URLs `git+` de `uvx`/`pip`, descargas de GitHub con `curl`/`wget`, `claude mcp add` / `add-json`, `brew tap`, `deno run npm:…` y subcomandos `sh -c` / `bash -lc`.

| Veredicto | Comportamiento del hook |
|---|---|
| `known-malicious` | Siempre bloquea el comando y explica el motivo (ni `LURECHECK_ALLOW` ni `LURECHECK_HIGH_ACTION` lo evitan) |
| `high` | Bloquea el comando y explica el motivo (usa `LURECHECK_ALLOW=<objetivo>` para permitir objetivos concretos o `LURECHECK_HIGH_ACTION=ask` para pedir confirmación) |
| `review` | Solicita confirmación mostrando las señales detectadas |
| `incomplete` | Permite continuar e informa a Claude que la verificación no pudo completarse |
| `no-lure-signals`, `not-found` | Permanece en silencio |

Si `lurecheck` falla o agota el tiempo límite (`15 s` por defecto, `LURECHECK_HOOK_TIMEOUT_MS`), el comando continúa sin bloquearse. Comandos sin repositorios ni paquetes (`ls`, `npm test`, `npx tsc`) se omiten en ~30 ms.

### Solo servidor MCP

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

Herramientas expuestas:
- `check_repo` — verifica un repositorio de GitHub, URL, `npm:<package>` o `pypi:<package>`
- `check_install_command` — extrae y verifica cada repo/paquete en un comando de shell
- `rank_candidates` — verifica hasta 8 candidatos en paralelo y los ordena de mayor a menor confianza
- `scan_local_config` — audita las configuraciones MCP locales y los directorios de skills instalados sin exponer secretos

### Codex CLI y Cursor *(experimental)*

Ambos comparten el mismo punto de entrada `lurecheck hook` (consulta la documentación de hooks de tu agente):

- **Codex CLI** (`PreToolUse` en Bash; solo admite bloqueo, por lo que `review` pasa): `npx -y lurecheck hook --agent codex`
- **Cursor** (`.cursor/hooks.json`, `beforeShellExecution`; devuelve `allow`, `ask` o `deny`): `npx -y lurecheck hook --agent cursor`

---

## Referencia CLI

```bash
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [ruta...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell command>"   # muestra qué repos/paquetes instalaría el comando
lurecheck hook [--agent claude|codex|cursor]
lurecheck mcp                       # ejecuta el servidor MCP por stdio
lurecheck update-ioc                # actualiza las listas públicas de repositorios maliciosos
```

**Objetivos admitidos:** `owner/repo`, cualquier URL de GitHub (incluido `codeload.github.com`), `github:owner/repo`, `gh:owner/repo`, `https://www.npmjs.com/package/<pkg>`, `npm:<package>`, `https://pypi.org/project/<pkg>`, `pypi:<package>` o nombre directo del paquete npm.

*Nota: `--lang` en la CLI admite actualmente `en` y `zh`. La salida cambia automáticamente a JSON cuando stdout no es un terminal.*

### Códigos de salida

| Código | Significado |
|---:|---|
| `0` | `no-lure-signals` (sin señales de señuelo) |
| `1` | Error, objetivo inválido o `not-found` |
| `2` | `review` (requiere revisión) |
| `3` | `high` o `known-malicious` (alto riesgo / malicioso conocido) |
| `4` | `incomplete` (incompleto, normalmente por límite de API) |

### Variables de entorno

| Variable | Valor por defecto | Propósito |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | Autenticación con GitHub API (60 → 5.000 pet./hora) |
| `LURECHECK_LANG` | Idioma del sistema (`en` / `zh`) | Idioma de salida de la CLI y el hook |
| `LURECHECK_ALLOW` | *(ninguno)* | Lista separada por comas de objetivos (`owner/repo`, URL de GitHub, paquete npm o `pypi:<package>`) que omiten el bloqueo heurístico `high` (nunca `known-malicious`) |
| `LURECHECK_HIGH_ACTION` | `deny` | Usa `ask` para pedir confirmación en lugar de bloquear en `high` heurístico (nunca `known-malicious`) |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | Tiempo máximo del hook en milisegundos |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | Directorio de caché HTTP e IOC |
| `LURECHECK_IOC_FILE` | *(ninguno)* | Lista local personalizada (un `owner/repo` o URL por línea) |

---

## Reglas de detección

Cada hallazgo incluye los datos que lo respaldan. El lenguaje reporta **señales**, no "malware", salvo que un informe público de amenazas nombre explícitamente el repositorio.

### Reglas decisivas (cualquiera → `high` / `known-malicious`)

| Regla | Qué detecta |
|---|---|
| `IOC_KNOWN_MALICIOUS` | Incluido en un informe público de amenazas (descargado en tiempo de ejecución) |
| `README_ARCHIVE_LURE` | La mayoría de los enlaces del README (o 3+ al mismo archivo) apuntan a un archivo comprimido/ejecutable (incluidos enlaces relativos); exime releases generados por CI con checksums y artefactos CI del mismo propietario (`nightly.link`, Actions) |
| `OBFUSCATED_INSTALL_COMMAND` | El README instruye ejecutar una carga base64 decodificada hacia un shell o un comando codificado de PowerShell |
| `CLONED_HISTORY_IMPERSONATION` | Repositorio no-fork que comparte un commit SHA con un repo homónimo mucho más popular (incluidas organizaciones), mientras la cuenta solo edita el README o incluye un archivo comprimido |

### Señales puntuadas (`30+` → `review`, `60+` → `high`)

| Categoría | Reglas |
|---|---|
| **Archivos y enlaces** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip`, etc.), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, acortadores), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **Agentes y paquetes npm** | `AGENT_ARTIFACT_AS_BINARY` ("skill"/"MCP" sin manifiesto instalado desde archivo comprimido), `NPM_REPOSITORY_MISMATCH` (paquete npm sin provenance cuyo repo de GitHub declarado no lo referencia) |
| **Historial e identidad** | `COPIED_HISTORY`, `LOOKALIKE_OWNER` (1–2 caracteres de diferencia con un autor popular), `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **Actividad e ingeniería social** | `STAR_BURST_THEN_FLAT` (80%+ de estrellas en 7 días y luego plano), `STARS_WITHOUT_ENGAGEMENT` (300+ estrellas, 0 forks), `PIRACY_BAIT`, `BYPASS_WARNINGS_COACHING` (guía al usuario para eludir alertas del sistema o antivirus), `FAKE_METRIC_BADGES` (insignias estáticas falsas de instalaciones/calificación), `ISSUES_DISABLED` |

### Señales de confianza (reducen la puntuación, nunca anulan reglas decisivas)

- `VERIFIED_ORGANIZATION` — organización de GitHub con dominio verificado
- `OFFICIAL_MCP_REGISTRY` — listado en `registry.modelcontextprotocol.io` (los dominios de proveedor pesan más que `io.github.*`)
- `CI_BUILT_RELEASES` — releases subidos por bots de CI (mayor peso con checksums o firmas)
- `NPM_PROVENANCE` — atestación de provenance en npm presente *(presencia verificada, firma no validada)*
- `ESTABLISHED_OWNER` — cuenta con 3+ años y 100+ seguidores
- `ORGANIC_ENGAGEMENT` — forks, observadores e issues/PRs orgánicos

---

## Privacidad, red y datos

- **Dominios contactados:** únicamente `api.github.com`, `registry.modelcontextprotocol.io`, `registry.npmjs.org` y `raw.githubusercontent.com` (para la lista IOC).
- **Sin telemetría:** cero analíticas, cero seguimiento y sin registro de cuenta.
- **Listas IOC descargadas en tiempo de ejecución:** no se empaquetan porque sus autores no adjuntaron licencia. Actualmente utiliza la [lista AgentBaiting de Island Security Research](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting) (~7.600 repositorios).
- **Historial agregado de estrellas:** desde julio de 2026 GitHub restringe las listas individuales de stargazers a administradores, por lo que `lurecheck` consulta series temporales agregadas.

---

## Evaluación

Medida el **2026-11-18** frente a repositorios FakeGit activos con **IOC desactivado** (solo heurísticas). Los repositorios legítimos se eligieron a mano priorizando casos difíciles: aplicaciones que publican `.exe`/`.zip`, extensiones de navegador en zip, mods/parches, repos de solo releases y espejos con Issues desactivados.

| Conjunto | Señuelos en `high` | Señuelos en `high` o `review` | Falsos positivos legítimos |
|---|---:|---:|---:|
| Holdout, reglas congeladas (200 señuelos / 89 legítimos) | 96.0% | 99.5% | 1 / 89 |
| Holdout, reglas finales | 96.0% | 99.5% | 0 / 89 |
| Conjunto de ajuste, reglas finales (200 señuelos / 183 legítimos) | 95.0% | 100.0% | 0 / 183 |

La primera fila es la medición estricta fuera de muestra. Su único falso positivo (`jellyfin-media-player`) enlazaba a sus builds nightly de CI, por lo que las reglas finales eximen los artefactos CI del propio propietario. Los resúmenes agregados están en [`eval/summary/`](eval/summary).

---

## Limitaciones

- Las heurísticas abiertas pueden evadirse; las señales difíciles de falsificar a bajo coste son las de confianza (organizaciones verificadas, registros oficiales, provenance de compilación).
- `no-lure-signals` **no** garantiza seguridad.
- Señuelos que colocan el enlace de descarga únicamente en un sitio de GitHub Pages externo (y no en el README) no se detectan (1 de 200 en el holdout).
- La evaluación cubre campañas tipo FakeGit; repositorios con código fuente malicioso (p. ej. entrevistas técnicas falsas) requieren un escáner de contenido.

---

## Desarrollo

```bash
npm ci
npm run typecheck
npm test          # offline: fixtures grabados + pruebas unitarias
npm run build     # empaqueta dist/ y sincroniza plugin/dist/
```

---

## Licencia

[MIT](LICENSE)
