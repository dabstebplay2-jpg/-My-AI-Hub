# Architecture

## Application and data flow

`src/App.tsx` composes the React desktop interface. `src/components/` implements chat, settings, the coding workbench and related panels. `src/core/` contains conversation state, model transports, tool routing, backup import, and workspace logic. The research pipeline under `src/core/research/` handles search planning, retrieval, evidence and response presentation. See the [interactive answer format](dynamic-ui-v1.md) for structured output.

The WebView calls Tauri commands through the adapters in `src/core/native.ts` and application feature modules. `src-tauri/src/lib.rs` registers commands and plugins. Rust handles workspace persistence, credentials, command execution and access checks. `src-tauri/src/public_web.rs` implements bounded public page reading. The native HTTP plugin serves configured model and search endpoints. `src-tauri/src/python_tool.rs` manages a Docker-backed runner implemented in `src-tauri/src/python_tool_runner.py`.

## Desktop boundaries

`src-tauri/capabilities/default.json` defines permissions for the main window. Tauri configuration in `src-tauri/tauri.conf.json` defines CSP, the development frontend URL, resources and installer settings. CSP limits renderer connections. Native HTTP permissions separately cover user-configured endpoints. Explicit file workflows can read files by absolute path. Static write scopes are limited, and dialogs can extend access to selected paths. Sensitive operations still rely on a trusted main renderer.

Conversation and workspace data are local runtime data. Windows Credential Manager services supported credential operations. Docker Python jobs and the optional Compose search service are separate from the desktop bundler. User data and Docker images are outside the source tree.

## Layout

| Area | Purpose |
| --- | --- |
| `assets/` and `src-tauri/icons/` | Application artwork and installer icon sources |
| `src/` | React frontend and TypeScript services |
| `src/core/fixtures/` | Synthetic TypeScript and document fixtures, plus a resolver for external historical fixtures |
| `src-tauri/` | Rust desktop backend, Python runner, Tauri capabilities and NSIS hook source |
| `scripts/` | Windows launcher helpers, lock regression tests and executable icon verification |
| `searxng-config/` | Optional search service configuration template |
