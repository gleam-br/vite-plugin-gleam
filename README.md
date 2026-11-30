# 🚀 vite-plugin-gleam

Plugin oficial do ecossistema `@gleam-br` para integrar a linguagem [Gleam](https://gleam.run) (target JavaScript) ao [Vite](https://vite.dev/).

Ele orquestra a compilação do projeto Gleam via CLI (`gleam build --target javascript`), resolve e carrega os artefatos `.mjs` compilados diretamente no grafo de módulos do Vite, oferece **HMR (Hot Module Replacement)** com envio de erros ao overlay do navegador, protege os watchers contra loops de build e inclui um **servidor de Mock API** embutido para desenvolvimento frontend.

---

## 📋 Pré-requisitos

- **Gleam CLI** instalado e disponível no `PATH` (ou caminho customizado via `options.bin`).
- **Node.js** (ESM/CJS) e **Vite** (`>=4.0.0`).
- Um arquivo `gleam.toml` válido na raiz do projeto Gleam (ou no diretório configurado em `options.cwd`) com `target = "javascript"`.

---

## 📦 Instalação

```bash
npm install -D vite-plugin-gleam
```

---

## ⚡ Uso Rápido

### Configuração mínima (`vite.config.js`)

```js
import { defineConfig } from "vite";
import gleam from "vite-plugin-gleam";

export default defineConfig({
  plugins: [gleam()],
});
```

### Configuração completa (`vite.config.ts`)

```ts
import { resolve } from "node:path";
import { defineConfig } from "vite";
import gleam, { LogLevel, type GleamPlugin } from "vite-plugin-gleam";

const gleamOptions: GleamPlugin = {
  cwd: ".", // Padrão: process.cwd()
  bin: "gleam", // Padrão: "gleam"
  log: {
    level: LogLevel.info, // "none" | "info" | "debug" | "trace"
    time: true, // Adiciona timestamp ISO nos logs
  },
  build: {
    warningsAsErrors: true, // Passa --warnings-as-errors ao gleam build
    noPrintProgress: false, // Exibe progresso do compilador Gleam
  },
  mock: {
    dir: "./mock", // Diretório com arquivos de mock (.js, .mjs, .ts)
    prefix: "/api", // Prefixo de URL interceptado no dev server
  },
};

export default defineConfig({
  plugins: [gleam(gleamOptions)],
  resolve: {
    alias: {
      "@gleam": resolve(__dirname, "./build/dev/javascript"),
    },
  },
});
```

### Importando módulos Gleam no JavaScript/TypeScript

```js
// Importando um arquivo .gleam diretamente
import { main } from "./src/app.gleam";

// Importando via protocolo virtual `gleam:`
import { main as appMain } from "gleam:app";
import * as prelude from "gleam:prelude";

main();
```

---

## ⚙️ Referência de Opções (`GleamPlugin`)

Todas as opções são opcionais. Algumas opções aceitam tanto formato plano (na raiz) quanto aninhado em `log` ou `build`.

| Opção | Tipo | Padrão | Descrição |
| :--- | :--- | :--- | :--- |
| `cwd` | `string` | `process.cwd()` | Diretório raiz do projeto Gleam (onde está o `gleam.toml`). Também aceito via `build.config`. |
| `bin` | `string` | `"gleam"` | Caminho ou nome do executável do compilador Gleam. Também aceito via `build.bin`. |
| `log` | `LogLevel \| "none" \| "info" \| "debug" \| "trace" \| { level?, time? }` | `{ level: "none", time: false }` | Controla a verbosidade dos logs do plugin e se o timestamp ISO deve ser exibido. |
| `time` | `boolean` | `false` | Atalho plano equivalente a `log.time`. |
| `warningsAsErrors` | `boolean` | `false` | Quando `true`, passa `--warnings-as-errors` ao `gleam build`. Também aceito via `build.warningsAsErrors`. |
| `noPrintProgress` | `boolean` | `true` | Quando `true`, passa `--no-print-progress` ao `gleam build`. Defina como `false` para exibir o progresso. Também aceito via `build.noPrintProgress`. |
| `build.bin` | `string` | `"gleam"` | Fallback para `bin`. |
| `build.config` | `string` | `process.cwd()` | Fallback para `cwd` (apesar do nome, recebe o diretório raiz, não o caminho do arquivo `gleam.toml`). |
| `build.warningsAsErrors` | `boolean` | `false` | Mesmo efeito de `warningsAsErrors`. |
| `build.noPrintProgress` | `boolean` | `true` | Mesmo efeito de `noPrintProgress`. |
| `mock` | `{ dir?: string; prefix?: string }` | `undefined` (desativado) | Ativa o middleware de Mock API no servidor de desenvolvimento do Vite. |
| `mock.dir` | `string` | `"./mock"` | Diretório relativo ao `cwd` contendo os arquivos de definição de rotas mock. |
| `mock.prefix` | `string` | `"/api"` | Prefixo de URL que será interceptado pelo servidor de mock. |

---

## 🧩 Funcionalidades e Arquitetura

### Fluxo no Ciclo de Vida do Vite

```mermaid
flowchart TD
  A["config()"] --> B["exclude(): ignora build/dev/javascript e build/packages"]
  B --> C["configureServer()"]
  C --> D["setupMockApi() (se options.mock)"]
  C --> E["watcher.add(dependencias locais)"]
  E --> F["buildStart()"]
  F --> G["projectConfig(): lê gleam.toml"]
  G --> H["projectBuild(): gleam build --target javascript"]
  H --> I["resolveId() -> load() -> transform()"]
  I --> J["handleHotUpdate() em .gleam"]
  J --> K{"Compilação OK?"}
  K -- "Sim" --> L["Invalida .gleam e .mjs no moduleGraph"]
  K -- "Não" --> M["Envia erro estruturado ao Vite Error Overlay (WS)"]
```

### 1. Compilação Automática (`buildStart` & `projectBuild`)
- Lê e faz o parse do `gleam.toml` via pacote `toml` (`projectConfig`), extraindo `name`, `version`, `target`, `javascript.typescript_declarations`, `dependencies` e `dev-dependencies`.
- Executa `gleam build --target javascript` usando `execa` com timeout fixo de 30 segundos, aplicando `--warnings-as-errors` e `--no-print-progress` conforme configurado.

### 2. Resolução de Módulos (`resolveId`)
- **Protocolo `gleam:`**:
  - `gleam:prelude` resolve diretamente para `<cwd>/build/dev/javascript/prelude.mjs`.
  - `gleam:<modulo>` pesquisa nos subdiretórios de pacotes dentro de `build/dev/javascript/<pacote>/<modulo>.mjs`.
- **Protocolo `hex:` e Imports Relativos**:
  - `hex:<pacote>/<modulo>` resolve diretamente para `build/dev/javascript/<pacote>/<modulo>.mjs` (convertendo `.gleam` para `.mjs` automaticamente).
  - Imports relativos (`./...`, `../...`) a partir de arquivos `.gleam` (inclusive em dependências locais `path = "..."`) ou artefatos em `build/dev/javascript` são mapeados para seus `.mjs` compilados, sem interceptar pacotes npm bare (ex.: `"react"`).

### 3. Carregamento e Transformação (`load` & `transform`)
- **`load(id)`**: Para qualquer módulo `.gleam`, calcula o caminho do `.mjs` compilado em tempo **O(1)** via `getCompiledMjsPath` (sem varredura de disco), suportando tanto arquivos em `src/` quanto dependências locais configuradas com `{ path = "..." }` no `gleam.toml`. Retorna `{ code, map: null }`.
- **`transform(code, id)`**: Atua como fallback para arquivos `.gleam`, lendo o `.mjs` compilado e gerando um source map via `magic-string`.
- **Compatibilidade Cross-Platform**: `normalizePath` converte barras invertidas do Windows (`\`) para POSIX (`/`) para consistência com Vite/Rollup/Rolldown.

### 4. Hot Module Replacement (HMR) e Error Overlay (`handleHotUpdate`)
- Ao editar qualquer arquivo `.gleam`, executa uma recompilação incremental (`projectBuild`).
- **Em caso de sucesso**: Invalida no `server.moduleGraph` tanto os nós do arquivo `.gleam` quanto os nós do arquivo `.mjs` compilado correspondente (`getModulesByFile`), retornando a lista combinada de módulos afetados.
- **Em caso de erro de compilação**: Envia um evento estruturado `{ type: "error", err: { message, stack, plugin, id } }` via `ctx.server.ws.send`, exibindo o erro do compilador Gleam diretamente no overlay do navegador e retornando `[]` para evitar quebrar o runtime.

### 5. Proteção de Watchers (`exclude`)
- Adiciona `**/build/dev/javascript/**` e `**/build/packages/**` em `server.watch.ignored` (preservando padrões já configurados pelo usuário).
- Adiciona `build/**` em `build.watch.exclude` quando `build.watch` está ativo.
- Evita loops infinitos de recarregamento quando o compilador Gleam grava novos artefatos em `build/`.

### 6. Servidor de Mock API Embutido (`options.mock`)
Quando `options.mock` é fornecido, o plugin registra um middleware no `ViteDevServer` antes dos middlewares internos do Vite:

- Carrega todos os arquivos `.js`, `.mjs` e `.ts` no diretório `mock.dir`.
- Intercepta requisições cujo caminho comece com `mock.prefix` (ex.: `/api/users` é mapeado para `GET /users`).
- Suporta **rotas exatas** (`"GET /users"`), **parâmetros dinâmicos** (`"GET /users/:id"`) e **wildcards** (`"GET /files/*"`).
- Suporta **respostas estáticas** (serializadas como JSON com latência simulada de 300ms) ou **handlers dinâmicos** `(req, res) => void`.
- Recarrega os arquivos de mock automaticamente quando modificados (`server.watcher.on("change")`).
- Retorna `404` com `{ "error": "Mock route not found" }` quando a rota começa com o prefixo mas não corresponde a nenhum mock definido.

**Exemplo de arquivo `./mock/users.js`:**

```js
export default {
  // Resposta estática JSON (delay simulado de 300ms)
  "GET /users": [
    { id: 1, name: "Alice" },
    { id: 2, name: "Bob" },
  ],

  // Rota com parâmetro dinâmico
  "GET /users/:id": (req, res) => {
    res.end(JSON.stringify({ url: req.url, status: "ok" }));
  },

  // Handler customizado para POST
  "POST /users": (req, res) => {
    res.statusCode = 201;
    res.end(JSON.stringify({ created: true }));
  },
};
```

### 7. Sistema de Logging (`LogLevel`)
- `none`: Suprime logs informativos e de debug (mas ainda imprime comandos prefixados com `$ `).
- `info`: Exibe eventos principais (`[buildStart]`, `[hotUpdate]`, `[resolve]`, etc.).
- `debug`: Inclui mensagens detalhadas prefixadas com `:>` (`[debug]`).
- `trace`: Inclui também logs de arquivos ignorados (`skip`).

### 8. Exports Públicos (`src/index.ts`)
- **Default export**: `plugin(options?: GleamPlugin): Plugin`
- **Values**: `LogLevel`, `Ext`
- **Types**: `GleamPlugin`, `GleamProject`, `GleamConfig`, `GleamDir`, `GleamBuild`, `GleamBuildOut`

---

## 🛠️ Desenvolvimento e Scripts

Estrutura do pacote:

```text
tools/vite-plugin-gleam/
├── src/
│   ├── index.ts      # Fábrica do plugin e hooks do Vite
│   ├── plugin.ts     # resolveId, load, transform, exclude, resolveHex, normalize
│   ├── project.ts    # Leitura do gleam.toml, execução do gleam build, mapeamento O(1)
│   ├── mock.ts       # Middleware de Mock API para o dev server
│   └── util.ts       # Constantes, enums (Ext, LogLevel), normalizePath e logger
└── tests/
    ├── e2e.test.ts       # Build E2E com Vite
    ├── hmr.test.ts       # Testes de HMR e envio de erros ao overlay
    ├── mock.test.ts      # Testes do middleware de Mock API
    ├── plugin.test.ts    # Testes de exclude, load e transform
    ├── project.test.ts   # Testes de opções, isGleam, replaceId e getCompiledMjsPath
    └── resolve.test.ts   # Testes de resolveId, resolveHex e normalize
```

Comandos disponíveis:

```bash
npm run dev         # Compila em modo watch (tsup)
npm run build       # Gera bundles ESM e CJS em dist/ (tsup)
npm run type-check  # Verificação de tipos TypeScript (tsc --noEmit)
npm test            # Executa a suíte de testes (vitest run)
npm run test:watch  # Executa testes em modo watch
```

---

## 🔍 Análise Crítica: Bugs, Débitos Técnicos e Melhorias

Abaixo estão os achados de uma auditoria estática e execução da suíte de testes (`npm run type-check` e `npm test`) sobre a versão `0.2.4` do pacote.

### ✅ Itens P0 Corrigidos

- [x] **`resolveId` (`src/plugin.ts`)**: Fluxo corrigido para tratar `gleam:`, `hex:` e imports relativos (ignorando bare npm specifiers) e proteção contra `ENOENT` em `findCompiledModule`.
- [x] **Watch de dependências locais (`src/index.ts`, `src/project.ts`)**: `configureServer` agora carrega `gleam.toml` antes de registrar watchers, descobre dependências locais `path = "..."` diretas e transitivas (com detecção de ciclos) e observa alterações no próprio `gleam.toml`.
- [x] **HMR instantâneo e serialização de build (`src/index.ts`, `src/project.ts`)**: Adicionado lock/coalescing em `runBuild` para evitar builds `gleam` concorrentes, correção de fronteira de diretório (`/`) em `getCompiledMjsPath` e fallback `getModulesByFile` / `getModuleById`.
- [x] **Mock API (`src/mock.ts`)**: Normalização POSIX para hot-reload no Windows, eventos `add`/`unlink`, verificação exata de fronteira do `prefix` (evitando `/api` casar `/apiv2`), escape de regex em rotas dinâmicas, retorno `Promise<void>` aguardado no `configureServer` e `Content-Type: application/json` no `404`.
- [x] **Declarações de tipos no build (`package.json`)**: `npm run build` agora executa `tsup && tsc --emitDeclarationOnly --noEmit false --outDir dist` (contornando a incompatibilidade do `rollup-plugin-dts` com TypeScript 7) e expõe `./dist/src/index.d.ts` em `types` e `exports`.
- [x] **Suíte de testes (`tests/`)**: Corrigidos os 3 testes que falhavam e adicionados testes para `gleam:prelude`, `hex:`, bare specifiers, watch/HMR de dependências locais diretas/transitivas e fronteira de prefixo no Mock API (**31/31 testes passando**).

---

### 🟡 Débitos Técnicos Remanescentes

1. **Leitura dupla de disco e bug off-by-one no `MagicString` em `transform` (`src/plugin.ts:98-184`)**
   - `load()` já lê e entrega o `.mjs` compilado para arquivos `.gleam`; em seguida, `transform()` lê novamente o mesmo `.mjs` de forma síncrona (`readFileSync`).
   - `new MagicString(projectFileCode).overwrite(0, Math.max(0, projectFileCode.length - 1), file)` tem um erro de *off-by-one* e gera um source map artificial sem mapeamento real linha a linha com o código Gleam.

2. **Inconsistências nas opções e no logger (`src/project.ts:71-124, 358-412`, `src/util.ts:41, 69-92`)**
   - Opções duplicadas/confusas entre raiz e objetos aninhados (`cwd` vs `build.config`, `bin` vs `build.bin`, `time` vs `log.time`, etc.).
   - `GLEAM_OPT_EMPTY.cwd` avalia `processCwd()` uma única vez no momento do `import` do módulo; se o `cwd` mudar antes de chamar `plugin()`, o valor fica obsoleto.
   - `LogLevel.none` não é realmente silencioso: `logger` (`src/util.ts:78`) sempre imprime mensagens que começam com `"$ "` (como `$ STARTUP OK` e `$ gleam build ...`).
   - `Ext.dts = ".dts"` (`src/util.ts:41`) está grafado incorretamente (deveria ser `".d.ts"`) e não é utilizado.
   - `build/dev/javascript` e timeout de `30000ms` (`src/project.ts:258`) são fixos (hardcoded), podendo causar falha em primeiro build com download de pacotes Hex.

3. **Qualidade de código, tipagem e empacotamento**
   - `tests/` está fora do `include` de `tsconfig.json` (`"include": ["src/**/*"]`).
   - `tsconfig.json` mantém `noUnusedLocals: false` e `noUnusedParameters: false`, ocultando símbolos mortos (`CONSTRAINTS` em `src/util.ts`).
   - `src/plugin.ts:193` muta o objeto `config` recebido no hook `config()` em vez de retornar um objeto parcial para merge pelo Vite.
   - `src/project.ts:32-33` usa `promisify(lstat)` / `promisify(readFile)` em vez de `node:fs/promises`.
   - `src/mock.ts:38` usa `import(moduleUrl)` nativo (em vez de `server.ssrLoadModule`), limitando arquivos `.ts` e acumulando entradas no cache ESM do Node a cada reload (`?t=${Date.now()}`).
   - `package.json`: `peerDependencies` declara `"vite": ">=4.0.0 || ^5.0.0 || ^6.0.0"` enquanto `devDependencies` já está em `"vite": "^8.3.0"`; `keywords` e `tsconfig.json` ainda carregam resquícios legados de `bun`/`bunup` (`bunup.config.ts`).

---

### 📋 Próximas Melhorias Recomendadas (P1 / P2)

#### Prioridade Média (P1 — Robustez & DX)
- [ ] Tornar configuráveis o `timeout` do `gleam build` e o `delay` do servidor de mock (`mock.delay`).
- [ ] Substituir `import(moduleUrl)` por `server.ssrLoadModule` em `src/mock.ts` para suportar `.ts` nativamente e evitar vazamento de cache ESM.
- [ ] Remover a leitura redundante de disco em `transform()` (ou unificar o pipeline apenas em `load()`).
- [ ] Incluir `tests/` na verificação de tipos (`tsconfig.test.json`).

#### Prioridade Baixa (P2 — Higiene & Manutenibilidade)
- [ ] Deprecar opções duplicadas (`build.config` vs `cwd`) e fazer `LogLevel.none` respeitar silêncio total.
- [ ] Migrar `promisify` em `src/project.ts` para `node:fs/promises` e retornar objeto parcial no hook `config()`.
- [ ] Ativar `noUnusedLocals` / `noUnusedParameters` no `tsconfig.json`, atualizar `peerDependencies` para Vite 7/8 e limpar referências legadas de `bun`/`bunup`.

---

## 🧪 Demos

- [vite-plugin-gleam-demo](https://github.com/gleam-br/vite-plugin-gleam-demo)
- [vite-ts-plugin-gleam-demo](https://github.com/gleam-br/vite-ts-plugin-gleam-demo)
- [vite-lustre-plugin-gleam-demo](https://github.com/gleam-br/vite-lustre-plugin-gleam-demo)
- [bun-plugin-gleam-demo](https://github.com/gleam-br/bun-plugin-gleam-demo)
- [bunup-plugin-gleam-demo](https://github.com/gleam-br/bunup-plugin-gleam-demo)

## 🙏 Agradecimentos

- [Enderchief/gleam-tools](https://github.com/enderchief/gleam-tools)
