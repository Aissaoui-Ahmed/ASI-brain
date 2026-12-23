# Superintelligence

A local-first VS Code coding assistant. It profiles the workspace, retrieves relevant code and approved project memory, proposes reviewed diffs, and runs project commands only in a configured Docker or Podman sandbox.

## Install

Install Superintelligence from the Visual Studio Marketplace in VS Code.

### Marketplace

1. Open VS Code.
2. Open the Extensions view (`Ctrl+Shift+X`, or `Cmd+Shift+X` on macOS).
3. Search for **Superintelligence**.
4. Select the extension published by **Aissaoui Ahmed** (`superintelligence.superintelligence-coding`) and click **Install**.
5. Reload VS Code if prompted, then open **Superintelligence** from the Activity Bar.

You can also install it from Quick Open (`Ctrl+P`, or `Cmd+P` on macOS):

```
ext install superintelligence.superintelligence-coding
```

Or from a terminal:

```
code --install-extension superintelligence.superintelligence-coding
```

Marketplace page: [https://marketplace.visualstudio.com/items?itemName=superintelligence.superintelligence-coding](https://marketplace.visualstudio.com/items?itemName=superintelligence.superintelligence-coding)

### VSIX

To install a packaged VSIX instead:

1. Open the Command Palette and run **Extensions: Install from VSIX...**.
2. Choose `superintelligence-coding-0.1.1.vsix`.
3. Reload VS Code if prompted, then open **Superintelligence** from the Activity Bar.

You still need a local model server such as Ollama or llama.cpp. Project commands and tests also need Docker or Podman plus a trusted sandbox image. See Setup below.

## Supported local model servers

Choose **Superintelligence: Test Chat Provider and Select Model** after selecting a provider in VS Code settings. The command checks the local model list and lets you set the chat model. Embedding models are not always distinguishable in a server's model list, so set `embeddingModel` to an embedding-capable model and run **Superintelligence: Test Embedding Provider**. Set API keys with the matching Superintelligence command; keys are stored in VS Code SecretStorage.

| Provider | Default API base URL | API type |
| --- | --- | --- |
| Ollama | `http://127.0.0.1:11434` | Ollama |
| LM Studio | `http://127.0.0.1:1234/v1` | OpenAI-compatible |
| Jan | `http://127.0.0.1:1337/v1` | OpenAI-compatible |
| llama.cpp server | `http://127.0.0.1:8080/v1` | OpenAI-compatible |
| vLLM | `http://127.0.0.1:8000/v1` | OpenAI-compatible |
| SGLang | `http://127.0.0.1:30000/v1` | OpenAI-compatible |
| MLX LM | `http://127.0.0.1:8080/v1` | OpenAI-compatible |
| Docker Model Runner | `http://127.0.0.1:12434/engines/v1` | OpenAI-compatible |
| Lemonade | `http://127.0.0.1:13305/api/v1` | OpenAI-compatible |
| Unsloth Desktop | Configure the API base URL shown in its Settings → API | OpenAI-compatible |
| Atomic Chat | `http://127.0.0.1:1337/v1` | OpenAI-compatible |
| Llama model server | `http://127.0.0.1:8080/v1` | OpenAI-compatible |
| Custom server | Configure its API base URL | OpenAI-compatible |

The provider's API prefix is added when needed. These are presets; ports and paths can differ in your installation, so use `modelEndpoint` or `embeddingEndpoint` to override them. Llama is a model family, so select the server application that hosts it or use the Llama model server preset.

Chat and embeddings can use different servers. By default, embeddings use the selected chat provider. In the Models tab, **Save server settings** persists the endpoint and model values to workspace settings, and **Save and test chat server** checks connectivity and reports returned models. The endpoint can be the API base (for llama.cpp, `http://127.0.0.1:8080` or `/v1`) or a full standard OpenAI route such as `/v1/chat/completions`; the extension normalizes it to the API base. **Fetch embedding models** asks the selected embedding server for its available model IDs and lets you choose one. If the server does not expose model discovery, enter an embedding-capable model ID manually. llama.cpp's `--embeddings` mode is for a dedicated embedding server, so keep your chat server and use a second llama.cpp endpoint for embeddings (or select another embedding provider).

### Pi, Hermes Agent, and OpenClaw

These are coding/agent runtimes rather than just model inference servers. Connect Superintelligence to the local inference server they use (for example, Ollama, LM Studio, vLLM, llama.cpp, or a custom OpenAI-compatible endpoint). The extension does not send coding tasks to their agent APIs: those agents can run their own tools and would bypass this extension's sandbox controls. Pi's RPC interface is an agent protocol; Hermes Agent's OpenAI-compatible API runs its agent toolset; OpenClaw's gateway endpoints run configured agents.

## Start and configure from the panel

Open **Superintelligence** from the Activity Bar to get the coding panel. It opens without requiring a model server. The initial provider is **Not configured**, so no Ollama connection is attempted on startup. Choose a provider in **Models**, set its endpoint/model, then enter a task in **Chat** and select **Send**; selected editor text is attached automatically. Type `@` in the chat box to find a workspace file; selecting a suggestion includes that file as task context, subject to ignore and secret-file filters. Direct @file edits and deletions use the local file contents without MCP discovery or a full reindex, then show a reviewed diff that requires approval. Create separate conversations with **New chat**; each session keeps its turns locally per workspace, and the **History** tab reopens saved sessions or clears them. Up to 100 sessions are retained. For llama.cpp, select **llama.cpp server**, set the endpoint if needed, then choose **Fetch llama.cpp models** to query `/v1/models` and select a returned model. If a task is started before a model is available, the panel offers a direct button to model setup. The panel tabs provide:

- **Models**: chat and embedding providers, endpoints, models, connectivity checks, and secure API-key setup.
- **History**: reopen a saved task and response or clear local history for this workspace.
- **MCP**: configure HTTP/HTTPS MCP servers, securely store optional bearer tokens, inspect tools, and enable servers for chat. Every proposed tool call shows its server, tool, and arguments and waits for approval. MCP results are treated as untrusted context.
- **Context**: index size, workspace indexing, and the detected workspace profile.
- **Sandbox**: Docker/Podman runtime, image, network mode, and the sandbox command runner.
- **Memory**: local feedback learning and project memory controls.

You can also open the panel with **Superintelligence: Open Coding Panel** from the Command Palette. Settings edited in the panel are saved to the current workspace's VS Code settings.

## Setup

1. Install Superintelligence, then open the Activity Bar panel.
2. Select `superintelligence.modelProvider`, configure an endpoint/model if needed, and use the provider test command. Configure a separate embedding provider if required.
3. Configure `superintelligence.sandboxRuntime` and a trusted Linux `superintelligence.sandboxImage` that contains the project's test tools and dependencies.
4. Start a task. Review the proposed diffs before applying them. Every file change requires that review; edits are never applied automatically.

To run from source, install dependencies and compile (`npm install`, `npm run compile`), then launch an Extension Development Host (`F5`, or **Run Extension**).

Index/profile discovery reads workspace files and editor/OS APIs. It does not invoke shell commands. Project commands, test commands, installs, and version checks are never run directly on the host. Tests detected for an edited task run automatically after edit approval, in a temporary workspace copy mounted into the configured container. If no sandbox image is configured, the extension reports that those tests did not run. The sandbox copies `node_modules` when present and skips secret files such as `.env`, `id_rsa`, `*.pem`, and `*.key`. Container network is disabled by default (`none`) and can be set to `bridge` in settings. Other project commands require explicit confirmation.

The container image should be trusted and configured by the user. The extension does not run an installation command or pull an image automatically. Indexes and approved memory are stored under VS Code global storage, separated by workspace. Disable built-in tools such as code execution in any model host where they can run outside the sandbox.

### Skills

Superintelligence includes bundled skills for file changes, documentation, debugging, testing, refactoring, code review, and additional stack-specific topics such as NestJS, React, and databases. Every task also loads the always-on `cognitive-architecture` skill, which makes the agent perceive the request, check verified facts, plan, act, and reflect before answering. It scores skill names, descriptions, and trigger phrases against each prompt and adds up to three matching skills to that task's model context. The agent can also call `load_skill` to list or read another skill on demand.

Workspace-specific skills are loaded from `.superintelligence/skills/<skill-name>/SKILL.md` and `.agents/skills/<skill-name>/SKILL.md` when present. A skill needs `name` and `description` in its frontmatter, followed by concise Markdown instructions. `triggers` are optional. Workspace skills override bundled skills with the same name, and `.superintelligence/skills` overrides `.agents/skills`. Always-on project guidance is loaded from `AGENTS.md`, `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, and `.superintelligence/rules/*.md`. Skill and rule guidance cannot bypass diff approval or sandbox rules.

### MCP transport and safety

The extension directly connects to configured MCP Streamable HTTP endpoints. Plain HTTP is allowed only for localhost; remote MCP servers must use HTTPS. Stdio server commands, OAuth flows, and automatic server installation are not supported. It discovers tools from enabled servers for a task; the model can request a tool call, but the extension displays the exact server, tool, and arguments and requires an explicit approval for every call. Only the approved tool result is sent back to the model. MCP server output is untrusted data. Each workspace stores its server URLs locally; optional bearer tokens use VS Code SecretStorage.

## Standalone operation

Superintelligence runs as its own editor extension and sidebar chat. It uses its configured local model provider, workspace retrieval index, approved memory, and sandbox settings directly. It does not require Gemini, a Gemini agent, or a Gemini MCP connection.

## Local learning

After a coding task, you can rate the response **Helpful**, **Needs work**, or **Skip**. A rating stores the task, a short response summary, changed paths, sandbox test outcome, and optional guidance locally for that workspace. Future similar tasks retrieve the relevant examples and use them to shape the response. This is feedback-based retrieval, not model fine-tuning; it does not change model weights. Turn it off with `superintelligence.selfLearningEnabled`, or inspect and delete records with **Superintelligence: Manage Learned Feedback**. Records are capped at the latest 100 per workspace.
