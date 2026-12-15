# My AI Hub

My AI Hub (DabsteB, also shown as DB AI) is a desktop workspace for working with AI models, conducting source-backed research, and collaborating with AI on local projects. Version 0.1.3 targets Windows. This private repository contains the application source. The project uses AI-assisted development.

## Features

- Connect a local or hosted model. Configure an OpenAI-compatible endpoint or use the Ollama adapter. The llama.cpp setup can discover model IDs on a running local server.
- Organize conversations and attachments by project. Search chat history, work with response artifacts, and import compatible backups.
- Run a direct web search with `/search` or use the research workflow for source links, page extracts, and evidence. Configure a search provider before use.
- Use the coding workbench to browse and edit a selected folder, review suggested changes, and create checkpoints. Local command and file-write workflows have explicit access controls.
- Run supported Python workflows in Docker. The chat Python tool requests approval for a run and can return files as response artifacts.

## Stack and architecture

The React and TypeScript frontend is built with Vite and runs in a Tauri 2 WebView. Rust handles native filesystem access, storage, credential management, public page reading and local execution. The Python runner executes inside a Docker container. See [Architecture](docs/ARCHITECTURE.md) and [component provenance](docs/PROVENANCE.md).

## Requirements

- Windows 10 or 11 x64 with Microsoft Edge WebView2 Runtime.
- Node.js and npm. The Windows validation environment used Node.js 26.
- Rust with the stable MSVC toolchain and the `x86_64-pc-windows-msvc` target. Install the Microsoft C++ build tools and Windows SDK.
- Optional Docker Desktop with Linux containers for the [Python tools](#python-tools). Docker Compose is optional for running SearXNG.
- A configured model endpoint for model-dependent features and a configured search provider for web research. Keep credentials in the application or in ignored local configuration.

## Setup and development

From the repository root in PowerShell:

```powershell
npm ci
npm run tauri:dev
```

You can also run `Start-DabsteB.cmd` after installing the dependencies. `npm run dev` starts the browser frontend for UI work. Use the Tauri command for features that require native IPC.

To run the optional SearXNG service, copy `searxng-config/settings.example.yml` to `searxng-config/settings.yml`, configure a local secret, then run `docker compose up -d`. When this settings file exists, the Windows launcher also tries to start this project's SearXNG service using Compose. Start Docker Desktop separately.

## Python tools

Start Docker Desktop in Linux container mode. From the repository root in PowerShell, prepare the images you need for Windows x64.

```powershell
# Standard library for the terminal and chat
docker pull python:3.12-slim

# Chat data mode for spreadsheets, images and plots
docker build --platform linux/amd64 -t dd-execution:3 docker/python-data
docker run --rm --network none dd-execution:3 python -I -B -c "import pandas, openpyxl, PIL, matplotlib.pyplot"
```

The [data image](docker/python-data/Dockerfile) pins the Python base by digest and checks the hashes of all [Linux amd64 wheels](docker/python-data/requirements.txt). Building requires access to Docker Hub and PyPI. The chat checks local tags when selecting Python tools and offers only installed modes. It never pulls Python images during execution. After adding an image, send a new request to refresh the available modes.

On a network with a private certificate authority, add `--secret id=pip_ca,src=path/to/ca-bundle.pem` to the build command. BuildKit mounts the trusted CA bundle only during package installation.

To verify a spreadsheet export with the actual runner, run the opt-in test after building the data image.

```powershell
cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml structured_python_data_image_exports_xlsx -- --ignored
```

## Build and tests

```powershell
npm run build
npm test
cargo check --locked --all-targets --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml
cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml
npm run tauri:build -- --bundles nsis
```

Run `npm run build` for the production frontend. The last command builds and bundles the Windows desktop application with NSIS. Use the locked dependency versions and report skipped tests separately. See [Contributing](CONTRIBUTING.md) for private fixtures and live test guidance.

## Development status and limitations

- Active development. Windows x64 is the validated build target. The NSIS package has been built and checked statically. A full install and uninstall in an isolated Windows session remains pending.
- Provider capabilities vary. Model, paid search, live network, and historical replay tests use explicit opt-in flags. Some require private inputs outside the checkout.
- Public page reading supports text extraction for supported formats. Browser JavaScript rendering and OCR are unavailable.
- The owner will decide the project license separately. Access to this repository is for authorized collaborators.
